import { RE2JS } from 're2js';
import type { CompiledSpec, RouteDefinition } from '../types/index.js';

function segment(pattern: string) {
  const names: string[] = [];
  let expression = '',
    start = 0,
    literal = 0;
  for (const match of pattern.matchAll(/\{([^{}]+)\}/g)) {
    const name = match[1];
    if (!name) throw new Error('Empty path parameter');
    const prefix = pattern.slice(start, match.index);
    literal += prefix.length;
    expression += RE2JS.quote(prefix) + '(.+?)';
    names.push(name);
    start = match.index + match[0].length;
  }
  const suffix = pattern.slice(start);
  const regex = RE2JS.compile(expression + RE2JS.quote(suffix));
  return { regex, names, weight: names.length ? literal + suffix.length : Infinity };
}

export interface MatchedRoute {
  route: RouteDefinition;
  params: Record<string, string>;
  template: string;
  methods: readonly string[];
  hasItemRoute: boolean;
}

type Match = MatchedRoute | { status: 404 } | { status: 405; allow: string; template: string };

export function createRouter(spec: CompiledSpec) {
  const groups = new Map<string, Map<string, RouteDefinition>>();
  for (const [key, route] of Object.entries(spec.operations)) {
    const space = key.indexOf(' ');
    const path = key.slice(space + 1);
    const group = groups.get(path) ?? new Map<string, RouteDefinition>();
    group.set(key.slice(0, space), route);
    groups.set(path, group);
  }
  const collections = new Set<string>();
  for (const path of groups.keys()) {
    if (/\/\{[^/{}]+\}$/.test(path)) collections.add(path.slice(0, path.lastIndexOf('/')));
  }
  const paths = Array.from(groups, ([template, group]) => ({
    template,
    group,
    methods: [...group.keys()].sort(),
    parts: template.split('/').slice(1).map(segment),
  }));
  paths.sort((a, b) => {
    for (const [i, part] of a.parts.entries()) {
      const other = b.parts[i];
      if (other && other.weight !== part.weight) return other.weight - part.weight;
    }
    return a.template < b.template ? -1 : a.template === b.template ? 0 : 1;
  });

  return (method: string, pathname: string): Match => {
    const segments = pathname.split('/').slice(1).map(decodeURIComponent);
    for (const { template, group, parts, methods } of paths) {
      if (parts.length !== segments.length) continue;
      const pairs: [string, string][] = [];
      const matches = parts.every(({ regex, names }, i) => {
        const matcher = regex.matcher(segments[i] ?? '');
        if (!matcher.matches()) return false;
        names.forEach((name, index) => pairs.push([name, matcher.group(index + 1) ?? '']));
        return true;
      });
      if (!matches) continue;
      const route = group.get(method);
      if (!route) return { status: 405, template, allow: methods.join(', ') };
      return {
        route,
        template,
        methods,
        hasItemRoute: collections.has(template),
        params: Object.fromEntries(pairs),
      };
    }
    return { status: 404 };
  };
}

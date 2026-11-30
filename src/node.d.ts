// The plugin typings ship without Node's; declare the one Node module the worker uses.
declare module 'node:os' {
  export function hostname(): string
}

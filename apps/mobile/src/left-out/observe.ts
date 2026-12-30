// Stands in for `expo-observe`; see `leftOutModules` in metro.base.js.
export const Observe = {
  configure: (_options: object) => {},
  dispatchEvents: () => Promise.resolve(),
  reportError: (_error: unknown) => {},
};

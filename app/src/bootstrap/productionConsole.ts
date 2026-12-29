const allowProductionConsole = (() => {
  if (!import.meta.env.PROD) return true;
  try {
    return window.localStorage.getItem('LOCALSCRIBE_ALLOW_PROD_CONSOLE') === '1';
  } catch {
    return false;
  }
})();

if (import.meta.env.PROD && !allowProductionConsole) {
  const noop = () => {};
  console.log = noop;
  console.info = noop;
  console.debug = noop;
  console.warn = noop;
  console.error = noop;
  console.group = noop;
  console.groupCollapsed = noop;
  console.groupEnd = noop;
  console.trace = noop;
}

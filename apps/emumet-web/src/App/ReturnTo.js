export const _currentReturnTo = (just) => (nothing) => () => {
  const value = new URLSearchParams(window.location.search).get("return_to");
  return value === null ? nothing : just(value);
};

export const encodeComponent = (value) => encodeURIComponent(value);

export const _currentVia = () => new URLSearchParams(window.location.search).get("then") ?? "";

export const currentPathname = () => window.location.pathname;

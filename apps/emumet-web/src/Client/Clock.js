export const readClock = () => ({ now: Date.now(), host: window.location.host });
export const currentErrorImpl = (just) => (nothing) => () => {
  const value = new URLSearchParams(window.location.search).get("error");
  return value === null || value === "" ? nothing : just(value);
};

// 見えない Turnstile。提出の直前に token を 1 つ取る (token は 1 回だけ使える)。
const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const TIMEOUT_MS = 30000;

let loading = null;

const load = () => {
  if (window.turnstile) return Promise.resolve();
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      loading = null;
      reject(new Error("turnstile script failed to load"));
    };
    document.head.appendChild(script);
  });
  return loading;
};

export const _token = (siteKey) => (onError, onSuccess) => {
  const container = document.createElement("div");
  // 操作が要るときだけ Turnstile が中身を出す
  container.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:50";
  document.body.appendChild(container);
  let widget = null;
  let done = false;
  const finish = (callback, value) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (widget !== null) window.turnstile.remove(widget);
    container.remove();
    callback(value);
  };
  const timer = setTimeout(() => finish(onError, new Error("turnstile timed out")), TIMEOUT_MS);
  load().then(
    () => {
      if (done) return;
      widget = window.turnstile.render(container, {
        sitekey: siteKey,
        appearance: "interaction-only",
        callback: (token) => finish(onSuccess, token),
        "error-callback": () => finish(onError, new Error("turnstile failed")),
      });
    },
    (error) => finish(onError, error),
  );
  return (_reason, _onCancelerError, onCancelerSuccess) => {
    finish(() => {}, undefined);
    onCancelerSuccess();
  };
};

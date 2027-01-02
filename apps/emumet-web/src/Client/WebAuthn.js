// passkey の作成と利用 (navigator.credentials)。options は BFF が返す Kratos の node の値 (JSON の文字列)、
// 結果は Kratos の webauthn.js と同じ形の JSON の文字列 (バイト列は padding なしの base64url)。
const decode = (value) => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const encode = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const descriptors = (list) => (list ?? []).map((item) => ({ ...item, id: decode(item.id) }));

const run = (start) => (onError, onSuccess) => {
  const controller = new AbortController();
  Promise.resolve()
    .then(() => start(controller.signal))
    .then(onSuccess, onError);
  return (_reason, _onCancelerError, onCancelerSuccess) => {
    controller.abort();
    onCancelerSuccess();
  };
};

export const _getPasskey = (options) =>
  run(async (signal) => {
    const publicKey = JSON.parse(options).publicKey;
    const credential = await navigator.credentials.get({
      signal,
      publicKey: { ...publicKey, challenge: decode(publicKey.challenge), allowCredentials: descriptors(publicKey.allowCredentials) },
    });
    const response = credential.response;
    return JSON.stringify({
      id: credential.id,
      rawId: encode(credential.rawId),
      type: credential.type,
      response: {
        authenticatorData: encode(response.authenticatorData),
        clientDataJSON: encode(response.clientDataJSON),
        signature: encode(response.signature),
        userHandle: response.userHandle ? encode(response.userHandle) : "",
      },
    });
  });

export const _createPasskey = (options) =>
  run(async (signal) => {
    const parsed = JSON.parse(options);
    const publicKey = (parsed.credentialOptions ?? parsed).publicKey;
    const credential = await navigator.credentials.create({
      signal,
      publicKey: {
        ...publicKey,
        challenge: decode(publicKey.challenge),
        user: { ...publicKey.user, id: decode(publicKey.user.id) },
        excludeCredentials: descriptors(publicKey.excludeCredentials),
      },
    });
    const response = credential.response;
    return JSON.stringify({
      id: credential.id,
      rawId: encode(credential.rawId),
      type: credential.type,
      response: { attestationObject: encode(response.attestationObject), clientDataJSON: encode(response.clientDataJSON) },
    });
  });

// passkey の名前の初期値 (この端末の OS の名前。利用者が変えられる)
export const deviceName = () => {
  const agent = navigator.userAgent;
  const found = [
    [/iPhone/, "iPhone"],
    [/iPad/, "iPad"],
    [/Android/, "Android"],
    [/Macintosh|Mac OS X/, "Mac"],
    [/Windows/, "Windows"],
    [/CrOS/, "Chromebook"],
    [/Linux/, "Linux"],
  ].find(([pattern]) => pattern.test(agent));
  return found ? found[1] : "この端末";
};

// window の focus と、タブが見える状態に戻った (visibilitychange → visible) ときに 1 回呼ぶ。
// 別タブから戻ってきたときに、一覧を取り直す (フロー B の連携の管理)。Client だけで呼ぶ。
export const onRefocusImpl = (callback) => () => {
  window.addEventListener("focus", () => callback());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") callback();
  });
};

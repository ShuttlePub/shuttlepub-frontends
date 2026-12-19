# link-consent-api 契約 (写し) の出典と用途

このディレクトリは、host リポジトリ `ShuttlePub/host` の `intents/emumet/contracts/link-consent-api/` の**逐語の写し**です。
正本は host です。内容を変えず、host が更新されたらこの写しを差し替えます。`README.md` と `examples/` は正本そのままで、この `SOURCE.md` だけが写し側のファイルです。

- 基準 commit: host `b93abe52656f1f7a622aa847c1d742f04cbeaa37` (この契約を最後に変更した commit。E11 は別のアカウントで続ける (D121) の例)
- 照合: `diff -r -x SOURCE.md <host>/intents/emumet/contracts/link-consent-api packages/auth-bun/contract/link-consent-api` が差分なし
- 使い道: `packages/auth-bun/link-consent.test.ts` (BFF が作る POST を例の POST と比べる)、`packages/auth-bun/link-consent-switch.test.ts` (E11 の BFF の扱いと導出の正例)、emumet-web の mock (`bff/emumet/link-consent-mock.ts`) の fixture

# link-consent-api 契約の例 (写し)

host リポジトリ `ShuttlePub/host` の `intents/emumet/contracts/link-consent-api/examples/E1.json … E11.json` の**逐語の写し**です
(正本は host。内容を変えず、host が更新されたらこの写しを差し替えます)。

- 基準 commit: host `b93abe52656f1f7a622aa847c1d742f04cbeaa37` (この契約を最後に変更した commit。E11 は別のアカウントで続ける (D121) の例)
- 照合: `diff -r <host>/intents/emumet/contracts/link-consent-api/examples packages/auth-bun/contract/link-consent-api/examples` が差分なし
- 使い道: `packages/auth-bun/link-consent.test.ts` (BFF が作る POST を例の POST と比べる)、`packages/auth-bun/link-consent-switch.test.ts` (E11 の BFF の扱いと導出の正例)、emumet-web の mock (`bff/emumet/link-consent-mock.ts`) の fixture
- U1 (Emumet のサーバ実装) のマージ後は、U1 が記録した実際の GET の応答 (ID を正規化) でも同じ試験を通す

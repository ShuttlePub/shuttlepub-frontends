# 実 TOTP の E2E (D145)

実 TOTP の試験は `e2e/tests/real-totp/` に置き、既定の CI には入らない。実行は `E2E_TOTP_MODE` で切り替える。

| 値 | 動き |
|---|---|
| `off` (既定) | `real-totp` は流れない |
| `auto` | `bash e2e/run.sh --phase totp` で、隔離した runner のコンテナで流す |
| `manual` | ホストで headed で流し、コードの入力の手前で止めて人が入力する |

## auto (隔離した runner)

```sh
EMUMET_CORE_DIR=<pin した Emumet> bash e2e/run.sh --phase totp
```

runner は Playwright の image のコンテナで、internal の network だけに参加する。docker の socket はなく、capability はすべて落とし、
rootfs は読み取り専用。Kratos の public には届かない。まず runner の smoke (`tests/runner/`) で到達性とログインの往復を確かめ、
`tests/real-totp/` があれば続けて流す (smoke が失敗すれば流さない)。結果は `e2e/test-results/totp/` に取り出す。

auto の実行が実行審査で拒否された場合は、迂回せず manual を使う。

## manual

real-totp の試験は、コードを入力する直前に `await page.pause()` を置く。スタックを起動した状態で次を実行し、Inspector が止まったら
認証アプリのコードを入力して再開する。

```sh
E2E_TOTP_MODE=manual bunx playwright test --config e2e/playwright.config.ts --project real-totp
```

TOTP の secret は画面に出る値を認証アプリに登録するだけで使い、ログや記録に書き写さない。

# Vendored: Ouro UI's action generator

`ouro-actions.mts` and `actions.claims.json` are copied unchanged from [ouro-ui-core v1.17.17](https://github.com/ourostack/ouro-ui-core/releases/tag/v1.17.17). Their SHA-256 hashes are in that release's `dist-manifest.json`, and `test/lib/mcp/declared-actions.server.test.ts` checks them:

| File | SHA-256 |
| --- | --- |
| `ouro-actions.mts` | `6f83f0ba73019dcfcf86c1b66818c8163babbf73c8821c571095c38a896be497` |
| `actions.claims.json` | `31c13994ddcdd54abfaffb4bf203b12f873747dbdcd995f90cc73c40cedd401a` |

Never edit them. To upgrade, download a newer release's files (`gh release download vX.Y.Z --repo ourostack/ouro-ui-core --pattern ouro-actions.mts --pattern actions.claims.json`), update the hashes here and in the test, and run `pnpm actions:generate`. Anything the generator can't do yet goes back to ouro-ui-core as a pull request with a test. The guide is [docs/guides/actions.md](https://github.com/ourostack/ouro-ui-core/blob/main/docs/guides/actions.md) there.

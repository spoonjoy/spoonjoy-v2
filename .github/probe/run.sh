set -uo pipefail
pnpm install --frozen-lockfile 2>&1 | tail -5
npx --yes shadcn@4.21.1 add ourostack/ouro-ui/fluid-surface#v1.3.1305 ourostack/ouro-ui/fluid-surface-tests#v1.3.1305 --yes 2>&1 | tail -60
echo "=== status"; git status --porcelain
mkdir -p probe-out
git diff > probe-out/diff.patch
git ls-files --others --exclude-standard -z | grep -zv '^probe' | xargs -0 -I{} cp --parents {} probe-out/ 2>/dev/null || true
git ls-files --others --exclude-standard | grep -v '^probe' > probe-out/new-files.txt
echo "=== new files"; cat probe-out/new-files.txt
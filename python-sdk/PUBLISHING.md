# Publishing the Python client

The distribution and import name are both `ssdiskdb` (`pip install ssdiskdb`, `import ssdiskdb`).
The version lives in one place: `__version__` in `src/ssdiskdb/__init__.py`. A version can be
uploaded to PyPI once only; bump it and add a `CHANGELOG.md` entry for every release.

## Check and build

```bash
cd python-sdk
python -m pip install --upgrade build twine pytest mypy
python -m mypy
SSDISKDB_CLI=../legacy/node-0.x/dist/cjs/cli/index.js python -m pytest   # needs `npm run build` in legacy/node-0.x/ first
rm -rf dist && python -m build
python -m twine check --strict dist/*
```

## Upload by hand

Create an API token at <https://pypi.org/manage/account/token/> (scope "Entire account" for the
first upload, since the project does not exist yet; afterwards make one scoped to `ssdiskdb` and
delete the first). Keep it out of the repository: put it in `~/.pypirc` (`%USERPROFILE%\.pypirc`
on Windows), which is outside this repository:

```ini
[pypi]
username = __token__
password = pypi-...

[testpypi]
repository = https://test.pypi.org/legacy/
username = __token__
password = pypi-...
```

TestPyPI is a separate site with its own account and token (<https://test.pypi.org/>).

```bash
# TestPyPI
python -m twine upload --repository testpypi dist/*
python -m venv /tmp/try && /tmp/try/bin/pip install --index-url https://test.pypi.org/simple/ ssdiskdb
/tmp/try/bin/python -c "import ssdiskdb; print(ssdiskdb.__version__)"

# PyPI
python -m twine upload dist/*
pip install ssdiskdb
```

## Upload from GitHub Actions (Trusted Publishing, no token)

`.github/workflows/publish.yml` builds, checks and publishes with OIDC. Set it up once:

1. On PyPI, open <https://pypi.org/manage/account/publishing/> (or, once the project exists,
   the project's Settings → Publishing) and add a GitHub publisher:
   owner `manojgowdain`, repository `ssdiskdb`, workflow `publish.yml`, environment `pypi`.
2. Do the same on <https://test.pypi.org/manage/account/publishing/> with environment `testpypi`.
3. On GitHub, Settings → Environments, create `pypi` (add yourself as a required reviewer so
   every upload waits for your approval) and `testpypi`.

Then:

- **TestPyPI:** Actions → "Publish Python client" → Run workflow → target `testpypi`.
- **PyPI:** push a tag `python-v<version>`, for example `git tag python-v0.1.0 && git push origin python-v0.1.0`.
  The workflow stops if the tag does not match `__version__`. Tags starting with `v` belong to
  the npm package and are ignored here.

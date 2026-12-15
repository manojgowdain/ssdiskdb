# Writing code in several languages

Every page that shows SSDiskDB code shows it in the languages a reader might use.
One choice of tab is remembered across the whole site: a Go developer picks **Go**
once and every page shows Go first.

## The tabs

Convert the page from `.md` to `.mdx` with `git mv` (keep the same slug), import the
components once after the front matter, and wrap each example:

~~~~mdx
import Tabs from "@theme/Tabs";
import TabItem from "@theme/TabItem";

<Tabs groupId="language" queryString="lang">
<TabItem value="node" label="Node.js">

```js
await db.set("session:42", { userId: 42 }, { ttl: 30_000 });
```

</TabItem>
<TabItem value="python" label="Python">

```python snippet
db.set("session:42", {"userId": 42}, ttl_ms=30_000)
```

</TabItem>
<TabItem value="go" label="Go">

```go snippet
if _, err := db.Set(ctx, "session:42", map[string]any{"userId": 42}, ssdiskdb.TTL(30*time.Second)); err != nil {
	return err
}
```

</TabItem>
</Tabs>
~~~~

- `groupId="language" queryString="lang"` exactly, on every `<Tabs>`.
- Tab values and labels, in this order, using only those that apply:
  `node` "Node.js", `python` "Python", `go` "Go", `redis` "Redis", `http` "HTTP",
  `cli` "CLI". Use `redis` for redis-cli or a Redis library, `http` for curl.
- Node.js, Python and Go always come first and always all three, unless the
  feature does not exist for that client. Then the tab says so in one sentence and
  shows the way that does work (a Redis library, the CLI or the HTTP API). Never
  invent an API.
- Blank lines around every fence and after `<TabItem ...>`; no indentation inside tabs.
- MDX: write `{` `}` `<` outside code as `\{`, `\}`, `&lt;`. Comments are `{/* */}`.
- MDX has no `<https://...>` autolinks: write `[https://...](https://...)`.
- Code that is the same in every language (shell commands, config files) stays
  outside tabs.

## Making sure the code is right

The APIs are in `python-sdk/src/ssdiskdb/client.py` and `go-sdk/commands.go`, and the
real answers of every operation are in `docs/content/api/*.mdx`. Read them; do not
guess names, arguments or return types.

Mark Python and Go code so `docs/scripts/check-language-examples.mjs` checks it:

- ```` ```python snippet ````: statements; `db` is a connected client and `json`,
  `time`, `timedelta`, `ssdiskdb` are imported.
- ```` ```go snippet ````: the body of `func run(ctx context.Context, db *ssdiskdb.Client) error`.
  Handle errors with `if err != nil { return err }`. Go refuses unused variables:
  use or print everything you declare. `fmt`, `time`, `errors`, `json`, `strings`,
  `os` and `ssdiskdb` are imported.
- ```` ```python runnable ```` / ```` ```go runnable ````: a whole program that
  connects with `"ssdiskdb://<api-key>@localhost:8971/my-app"`.
- Put a ```` ```text output ```` block right after the code (inside the same tab)
  when printed output matters; it must match exactly.

Every snippet runs on its own in an empty namespace, so create what it reads.

Check Python with `node scripts/check-language-examples.mjs <file-filter>` (after
`npm run build` in `sdk/`). Go is not installed on this machine: write Go with care,
compare it with `go-sdk/docs_examples_test.go` and the signatures in
`go-sdk/commands.go`, and CI compiles and runs it.

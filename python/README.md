# wpxmcp

An MCP server that lets AI assistants manage self-hosted WordPress sites: content, SEO, performance profiling, security checks, plugins, themes, WP-CLI and guarded SQL, across many sites from one server. Free and open source (MIT).

This PyPI package is a launcher for the wpxmcp server, which is a Node.js program. The package bundles the server as a single file, so there is nothing else to download, but **Node.js 22 or newer must be installed** and on your `PATH`.

## Run it

```bash
uvx wpxmcp --doctor        # check your configuration and connection
uvx wpxmcp                 # start the server over stdio
```

`pipx run wpxmcp` and `pip install wpxmcp` work the same way.

## Configure a site

Create an Application Password in WordPress under **Users → Profile → Application Passwords**, then pass three environment variables:

```bash
export WORDPRESS_URL=https://example.com
export WORDPRESS_USERNAME=admin
export WORDPRESS_APP_PASSWORD="abcd EFGH ijkl MNOP qrst UVWX"
uvx wpxmcp --doctor
```

For several sites, set `WPX_SITES` to a JSON list instead. Every option is in the [configuration reference](https://github.com/alokemajumder/wpxmcp/blob/main/docs/CONFIGURATION.md).

## Add it to an MCP client

```json
{
  "mcpServers": {
    "wpxmcp": {
      "command": "uvx",
      "args": ["wpxmcp"],
      "env": {
        "WORDPRESS_URL": "https://example.com",
        "WORDPRESS_USERNAME": "admin",
        "WORDPRESS_APP_PASSWORD": "abcd EFGH ijkl MNOP qrst UVWX"
      }
    }
  }
}
```

With Claude Code:

```bash
claude mcp add wpxmcp -e WORDPRESS_URL=https://example.com -e WORDPRESS_USERNAME=admin \
  -e "WORDPRESS_APP_PASSWORD=abcd EFGH ijkl MNOP qrst UVWX" -- uvx wpxmcp
```

## Good to know

- New content is created as a draft, deletes go to the trash, and destructive or bulk operations preview first and need a confirmation token.
- Set `WPX_TOOLS=content,taxonomy,media` to expose only the tool groups you need and cut the tool list a model has to read.
- If `node` is not on `PATH`, point `WPXMCP_NODE` at the binary.
- A shared, always-on deployment is better run on Cloudflare Workers; see the [deploy guide](https://wpxmcp.com/deploy).

## Links

- Website and setup guide: https://wpxmcp.com
- Source, issues and full documentation: https://github.com/alokemajumder/wpxmcp
- Tool reference: https://github.com/alokemajumder/wpxmcp/blob/main/docs/TOOLS.md
- Security policy: https://github.com/alokemajumder/wpxmcp/blob/main/SECURITY.md

wpxmcp is an independent project, not affiliated with the WordPress Foundation or Automattic.

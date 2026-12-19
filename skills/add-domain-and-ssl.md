---
name: add-domain-and-ssl
description: adding a custom domain to a site, DNS records, Let's Encrypt and custom certificates
---
# Add a domain and a certificate

Every site already has a free `on-forge.com` address with HTTPS. Custom domains are added on top. Each custom domain has its own Nginx configuration and its own certificate, so adding one does not disturb the others.

## Steps
1. `list_domains` to see what the site has.
2. `create_domain` with `name`, `www_redirect_type` and `allow_wildcard_subdomains`:
   - `from-www` redirects `www.example.com` to `example.com` (the usual choice)
   - `to-www` redirects `example.com` to `www.example.com`
   - `none` serves only the exact name
   - a wildcard covers every subdomain and still serves the apex
3. `get_domain_dns_instructions` returns the DNS records the user must create. Give them to the user exactly as returned. You cannot change DNS through Forge.
4. Certificate: `create_certificate` with `type: "letsencrypt"` and `letsencrypt.verification_method`:
   - `dns-01` (recommended): the user creates one CNAME that points at a Forge verification target, and it keeps working for renewals. It is the only option for wildcards and the reliable one behind a CDN or proxy. The CNAME must stay in place or renewals fail.
   - `http-01`: needs the domain already resolving to the server with port 80 open to the internet. It fails behind most proxies.
5. Watch `list_domain_certificates` until the certificate is installed and active, and `list_domains` until the domain is `enabled`.
6. Optional: `domain_action` with `mark-as-primary`. This renames the site's directory on the server, which can break scripts that hard-code the path. Deploy scripts should use `$FORGE_SITE_PATH`.

Once a certificate is installed, Forge redirects HTTP to HTTPS for that domain.

## Other certificate types
- `existing`: the user's own certificate and private key. Have the user install these in the Forge dashboard so the private key does not pass through the conversation.
- `csr`: Forge generates a key and a signing request for a commercial certificate authority.
- `clone`: copies a certificate from another site by `clone.certificate_id`.

Only Let's Encrypt certificates renew automatically. The other three types must be replaced by hand before they expire: tell the user.

## Things that go wrong
- Verification fails with `http-01`: the DNS record has not propagated, or a proxy such as Cloudflare is in front. Switch to `dns-01`.
- Cloudflare's own edge certificate covers only the domain and its first-level subdomains. Nested subdomains such as `staging.api.example.com` need proxying off and a certificate on Forge.
- Sites created before October 2025 use an older model: one Nginx configuration and one shared certificate for all the site's domains, no per-domain www setting, and wildcard certificates that need DNS provider credentials. Forge cannot migrate such a site; the per-domain features need a new site.

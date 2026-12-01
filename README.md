# Framer writer

A tiny Vercel function that n8n calls to write a prospect page into the Framer CMS.
n8n Cloud can't load the `framer-api` package, so this does that one step.

- `POST /api/write` with header `x-writer-secret` and body `{ slug, fields, proofRefs }` → creates or updates the item in **Prospect Pages**. New items start as **drafts**; existing items keep their status.
- `GET /api/write` with the same header → checks the connection and lists the collections it can see.

## Deploy (about 10 minutes)

1. Put this folder in a new GitHub repository (private is fine).
2. In Vercel: **Add New → Project → Import** that repository. No build settings needed.
3. Under **Settings → Environment Variables**, add:

| Name | Value |
|---|---|
| `FRAMER_PROJECT_URL` | `https://framer.com/projects/Propeller-Staging--AvtT8J9h5jPaTHcpkmkh` |
| `FRAMER_API_KEY` | your Framer Server API key |
| `WRITER_SECRET` | a long random string (also goes into n8n) |
| `SITE_URL` | `https://www.propeller-commerce.com` |
| `FRAMER_BRANCH_ID` | optional. `gnh9u123s` writes to the indigo-halo branch while testing. Remove it after merging to main. |

4. Redeploy after adding the variables (Deployments → ⋯ → Redeploy).

No GitHub? From this folder on your computer: `npx vercel` (log in when asked), add the variables in the Vercel dashboard, then `npx vercel --prod`.

## Check it

```bash
curl -H "x-writer-secret: YOUR_SECRET" https://YOUR-PROJECT.vercel.app/api/write
```
Expected: `{"ok":true,"collections":[..., "Prospect Pages", "Customer Proofs"]}`

## Connect n8n

- **Input + settings → writerUrl**: `https://YOUR-PROJECT.vercel.app/api/write`
- **Write to Framer CMS → Credential**: new *Header Auth* credential, Name `x-writer-secret`, Value = your `WRITER_SECRET`.

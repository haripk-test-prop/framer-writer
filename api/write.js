// Framer writer: receives one prospect page from n8n and upserts it into the
// Framer CMS "Prospect Pages" collection via the Framer Server API.
//
// POST /api/write   body: { slug, fields: { "<Field name>": "text", ... }, proofRefs: { "Match 1 proof": "pricing", ... }, draft? }
// GET  /api/write   health check: connects to Framer and lists the collections it can see
//
// Env vars (set in Vercel → Project → Settings → Environment Variables):
//   FRAMER_PROJECT_URL  e.g. https://framer.com/projects/Propeller-Staging--AvtT8J9h5jPaTHcpkmkh
//   FRAMER_API_KEY      Framer Server API key (Site settings → API Keys)
//   WRITER_SECRET       any long random string; n8n sends it in the x-writer-secret header
//   SITE_URL            e.g. https://www.propeller-commerce.com (used to build the page link)
//   FRAMER_BRANCH_ID    optional: write to this Framer branch instead of main (e.g. gnh9u123s while testing)

import { connect } from "framer-api"

const PAGES = "Prospect Pages"
const PROOFS = "Customer Proofs"

async function openProject() {
  const framer = await connect(process.env.FRAMER_PROJECT_URL, process.env.FRAMER_API_KEY)
  const branchId = process.env.FRAMER_BRANCH_ID
  if (branchId) {
    const branch = await framer.getBranch(branchId)
    if (!branch) throw new Error(`Framer branch "${branchId}" not found`)
    await branch.switch()
  }
  return framer
}

function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body
  if (typeof req.body === "string" && req.body) return JSON.parse(req.body)
  return {}
}

export default async function handler(req, res) {
  if (!process.env.WRITER_SECRET || req.headers["x-writer-secret"] !== process.env.WRITER_SECRET) {
    return res.status(401).json({ error: "Missing or wrong x-writer-secret header" })
  }
  if (req.method !== "POST" && req.method !== "GET") {
    return res.status(405).json({ error: "Use POST to write, GET to check the connection" })
  }

  let framer
  try {
    framer = await openProject()
    const collections = await framer.getCollections()

    if (req.method === "GET") {
      return res.status(200).json({ ok: true, collections: collections.map(c => c.name) })
    }

    const { slug, fields = {}, proofRefs = {}, draft = true } = readBody(req)
    if (!slug) return res.status(400).json({ error: "slug is required" })

    const pages = collections.find(c => c.name === PAGES)
    const proofs = collections.find(c => c.name === PROOFS)
    if (!pages || !proofs) {
      return res.status(500).json({
        error: `Collections "${PAGES}" / "${PROOFS}" not found on this branch. Merge the Framer branch into main, or set FRAMER_BRANCH_ID.`,
        collectionsSeen: collections.map(c => c.name),
      })
    }

    const byName = Object.fromEntries((await pages.getFields()).map(f => [f.name, f]))
    const proofBySlug = Object.fromEntries((await proofs.getItems()).map(it => [it.slug, it.id]))

    const fieldData = {}
    const missing = []
    for (const [name, value] of Object.entries(fields)) {
      const field = byName[name]
      if (!field) { missing.push(name); continue }
      fieldData[field.id] = { type: "string", value: value == null ? "" : String(value) }
    }
    for (const [name, key] of Object.entries(proofRefs)) {
      const field = byName[name]
      if (!field) { missing.push(name); continue }
      if (!proofBySlug[key]) return res.status(400).json({ error: `No Customer Proofs item with slug "${key}"` })
      fieldData[field.id] = { type: "collectionReference", value: proofBySlug[key] }
    }
    if (missing.length) return res.status(400).json({ error: "Unknown Framer fields: " + missing.join(", ") })

    const existing = (await pages.getItems()).find(it => it.slug === slug)
    if (existing) {
      // Update in place; keep its current draft/live status (addItems resets it otherwise).
      await pages.addItems([{ id: existing.id, slug, fieldData, draft: Boolean(existing.draft) }])
    } else {
      // New pages start as drafts so someone reviews them before they go live.
      await pages.addItems([{ slug, fieldData, draft: Boolean(draft) }])
    }
    let saved = (await pages.getItems()).find(it => it.slug === slug)
    // Some API versions ignore `draft` on create: set it explicitly afterwards.
    if (!existing && draft && saved && !saved.draft) {
      saved = (await saved.setAttributes({ draft: true })) || saved
    }

    const site = (process.env.SITE_URL || "").replace(/\/$/, "")
    return res.status(200).json({
      status: existing ? "updated" : "created",
      itemId: saved?.id ?? null,
      slug,
      draft: saved?.draft ?? Boolean(draft),
      pageUrl: site ? `${site}/for/${slug}` : `/for/${slug}`,
      branch: process.env.FRAMER_BRANCH_ID || "main",
    })
  } catch (err) {
    return res.status(500).json({ error: err?.message || String(err) })
  } finally {
    if (framer) await framer.disconnect().catch(() => {})
  }
}

// Framer writer: receives one prospect page from n8n and upserts it into the
// Framer CMS "Prospect Pages" collection via the Framer Server API.
//
// POST /api/write   body: { slug, fields: { "<Field name>": "text", ... }, proofRefs: { "Match 1 proof": "pricing", ... },
//                           translations?: { nl: { "<Field name>": "Dutch text", ... } }, locale?, draft?, publish? }
//                   fields are the base (English) values. translations adds the same fields in other locales set up in
//                   Framer (e.g. "nl"), all saved and published in one go.
//                   locale: "nl" instead treats `fields` as Dutch only and keeps the English values as they are.
//                   A field with no English value gets the translated text as its base too, so nothing shows up empty.
//                   publish: true publishes the site and deploys it to the custom domain after saving the page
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

    const body = readBody(req)
    const { slug, fields = {}, proofRefs = {}, draft = true, publish = false } = body
    const localeCode = String(body.locale || "en").toLowerCase()
    const draftGiven = Object.prototype.hasOwnProperty.call(body, "draft")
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

    // Base (English) texts and translations per locale.
    const defaultLocale = await framer.getDefaultLocale()
    const locales = await framer.getLocales()
    const baseCode = String(defaultLocale?.code || "en").toLowerCase()
    const findLocale = code => locales.find(l => String(l.code).toLowerCase() === code)
      || locales.find(l => String(l.code).toLowerCase().split("-")[0] === code.split("-")[0])
    const isBase = !localeCode || localeCode === baseCode
    const baseTexts = isBase ? fields : {}
    const translationsByCode = { ...(body.translations || {}) }
    if (!isBase) translationsByCode[localeCode] = fields
    const targets = []
    for (const [code, texts] of Object.entries(translationsByCode)) {
      if (!texts || typeof texts !== "object" || !Object.keys(texts).length) continue
      const loc = findLocale(String(code).toLowerCase())
      if (!loc) return res.status(400).json({ error: `Locale "${code}" is not set up in Framer. Available: ${[defaultLocale?.code, ...locales.map(l => l.code)].filter(Boolean).join(", ")}` })
      targets.push({ loc, texts })
    }

    const existing = (await pages.getItems()).find(it => it.slug === slug)

    const fieldData = {}
    const missing = []
    const names = new Set([...Object.keys(baseTexts), ...targets.flatMap(t => Object.keys(t.texts))])
    for (const name of names) {
      const field = byName[name]
      if (!field) { missing.push(name); continue }
      const str = v => (v == null ? "" : String(v))
      const valueByLocale = {}
      for (const t of targets) if (name in t.texts) valueByLocale[t.loc.id] = { action: "set", value: str(t.texts[name]) }
      let base
      if (name in baseTexts) base = str(baseTexts[name])
      else {
        // Keep the current English value; if there is none, use the translation so the base is not empty.
        const current = existing?.fieldData?.[field.id]?.value
        base = typeof current === "string" && current !== "" ? current : str(targets.find(t => name in t.texts)?.texts[name])
      }
      fieldData[field.id] = Object.keys(valueByLocale).length ? { type: "string", value: base, valueByLocale } : { type: "string", value: base }
    }
    for (const [name, key] of Object.entries(proofRefs)) {
      const field = byName[name]
      if (!field) { missing.push(name); continue }
      if (!proofBySlug[key]) return res.status(400).json({ error: `No Customer Proofs item with slug "${key}"` })
      fieldData[field.id] = { type: "collectionReference", value: proofBySlug[key] }
    }
    if (missing.length) return res.status(400).json({ error: "Unknown Framer fields: " + missing.join(", ") })

    if (existing) {
      // Update in place. Use the requested draft status if one was sent, otherwise keep the current one
      // (addItems would reset it).
      await pages.addItems([{ id: existing.id, slug, fieldData, draft: draftGiven ? Boolean(draft) : Boolean(existing.draft) }])
    } else {
      // New pages start as drafts so someone reviews them before they go live.
      await pages.addItems([{ slug, fieldData, draft: Boolean(draft) }])
    }
    let saved = (await pages.getItems()).find(it => it.slug === slug)
    // Some API versions ignore `draft` on create: set it explicitly afterwards.
    if (!existing && draft && saved && !saved.draft) {
      saved = (await saved.setAttributes({ draft: true })) || saved
    }

    // Optionally publish the whole site and deploy it to the custom domain.
    let published = false, publishError = null, hostnames = []
    if (publish && !(saved?.draft)) {
      if (process.env.FRAMER_BRANCH_ID) {
        publishError = "Not published: the writer is set to a test branch (FRAMER_BRANCH_ID). Remove it after merging to main."
      } else {
        try {
          const result = await framer.publish()
          const deployed = await framer.deploy(result.deployment.id)
          hostnames = (deployed || []).map(h => h.hostname || h.name || String(h))
          published = true
        } catch (e) {
          publishError = "Saved, but publishing failed: " + (e?.message || String(e))
        }
      }
    }

    const site = (process.env.SITE_URL || "").replace(/\/$/, "")
    return res.status(200).json({
      status: existing ? "updated" : "created",
      itemId: saved?.id ?? null,
      slug,
      draft: saved?.draft ?? Boolean(draft),
      published,
      publishError,
      hostnames,
      pageUrl: `${site}/for/${slug}`,
      pageUrls: Object.fromEntries([[baseCode, `${site}/for/${slug}`], ...targets.map(t => [String(t.loc.code), `${site}/${t.loc.slug || t.loc.code}/for/${slug}`])]),
      branch: process.env.FRAMER_BRANCH_ID || "main",
    })
  } catch (err) {
    return res.status(500).json({ error: err?.message || String(err) })
  } finally {
    if (framer) await framer.disconnect().catch(() => {})
  }
}

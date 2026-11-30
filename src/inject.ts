// Runs inside the news page (same role as BibBot's content script): finds the
// site definition and derives the search query/date range for the library.
import sites from '../vendor/bibbot/sites'
import Extractor from '../vendor/bibbot/extractor'

;(window as any).__bibbot = (host: string) => {
  const site = sites[host]
  const siteBot: any = { start() {}, hideBot() {}, startInfoExtraction() {} }
  const ex = new Extractor(site, document.body, siteBot)
  siteBot.extractor = ex
  siteBot.runSelectorQuery = (s: any) => ex.runSelectorQuery(s)
  const paywall = ex.hasPaywall()
  ex.shouldExtract() // runs the site's own pre-step (e.g. hiding the paywall)
  const text = (s: any) => { try { return s ? ex.runSelectorQuery(s) : '' } catch { return '' } }
  const og = document.querySelector('meta[property="og:title"]')?.getAttribute('content')
  return {
    paywall,
    articleInfo: ex.extractArticleInfo(),
    title: text(site.selectors.headline) || og || document.title,
    date: text(site.selectors.date),
  }
}

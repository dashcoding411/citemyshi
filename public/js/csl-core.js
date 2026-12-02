// The citation formatter shared by the browser worker (format-worker.js) and
// the test suite. `getText(path)` reads files shipped with the site
// (/styles/*.csl, /locales/*); `getServerStyle(name)` fetches any other style.
import { tidyEdition } from './edition.js';

export function createFormatter({ CSL, getText, getServerStyle }) {
  const styles = new Map();  // name -> Promise<{ name, title, isNote, defaultLocale, xml }>
  const locales = new Map(); // code -> xml
  let localesMeta = null;
  const engines = new Map(); // `${style}|${lang}` -> { engine, map }; big styles use ~100MB each, so keep 2

  const decode = s => String(s || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#38;/g, '&').replace(/&#60;/g, '<').replace(/&#62;/g, '>');

  function parseStyle(xml) {
    const parent = xml.match(/<link[^>]*href="https?:\/\/www\.zotero\.org\/styles\/([^"]+)"[^>]*rel="independent-parent"/)
      || xml.match(/<link[^>]*rel="independent-parent"[^>]*href="https?:\/\/www\.zotero\.org\/styles\/([^"]+)"/);
    return {
      title: decode((xml.match(/<title>([^<]*)<\/title>/) || [])[1]),
      defaultLocale: (xml.match(/<style[^>]*default-locale="([^"]+)"/) || [])[1],
      isNote: /<style[^>]*class="note"/.test(xml),
      parent: parent?.[1],
    };
  }

  // The most-used styles ship with the website; anything else comes from the server.
  function loadStyle(name) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) return Promise.reject(new Error('Invalid style name'));
    if (styles.has(name)) return styles.get(name);
    const p = (async () => {
      let xml = null;
      try { xml = await getText(`/styles/${name}.csl`); if (!/<style[\s>]/.test(xml)) xml = null; } catch {}
      if (!xml) {
        return getServerStyle(name);
      }
      const info = parseStyle(xml);
      if (info.parent) {
        const parent = await loadStyle(info.parent);
        return { name, title: info.title || parent.title, isNote: parent.isNote, defaultLocale: info.defaultLocale || parent.defaultLocale, xml: parent.xml };
      }
      return { name, title: info.title || name, isNote: info.isNote, defaultLocale: info.defaultLocale, xml };
    })();
    styles.set(name, p);
    p.catch(() => styles.delete(name));
    return p;
  }

  async function ensureLocale(lang) {
    localesMeta ||= await getText('/locales/locales.json').then(JSON.parse).catch(() => ({ 'primary-dialects': {} }));
    const base = String(lang).split('-')[0];
    for (const code of [lang, localesMeta['primary-dialects']?.[base], 'en-US']) {
      if (!code) continue;
      if (locales.has(code)) return code;
      try { locales.set(code, await getText(`/locales/locales-${code}.xml`)); return code; } catch {}
    }
    return 'en-US';
  }

  function retrieveLocale(code) {
    if (locales.has(code)) return locales.get(code);
    const base = String(code).split('-')[0];
    const dialect = localesMeta?.['primary-dialects']?.[base];
    if (dialect && locales.has(dialect)) return locales.get(dialect);
    for (const [k, v] of locales) if (k.startsWith(`${base}-`)) return v;
    return locales.get('en-US') || false;
  }

  const ROLES = ['author', 'editor', 'translator', 'director', 'performer', 'composer', 'interviewer', 'recipient', 'illustrator', 'container-author', 'collection-editor', 'editorial-director', 'producer', 'host', 'guest', 'narrator', 'compiler', 'contributor', 'executive-producer', 'chair', 'organizer', 'curator'];

  // citeproc is picky about stray or empty fields
  function sanitizeItem(item) {
    const out = {};
    for (const [k, v] of Object.entries(item)) {
      if (v === '' || v == null || (Array.isArray(v) && !v.length) || k.startsWith('_')) continue;
      out[k] = v;
    }
    for (const role of ROLES) {
      if (!out[role]) continue;
      out[role] = out[role]
        .map(n => n.literal ? { literal: n.literal } : { given: n.given || undefined, family: n.family || undefined, suffix: n.suffix || undefined, 'non-dropping-particle': n['non-dropping-particle'] || undefined, 'dropping-particle': n['dropping-particle'] || undefined })
        .filter(n => n.literal || n.family || n.given);
      if (!out[role].length) delete out[role];
    }
    for (const d of ['issued', 'accessed', 'original-date', 'event-date', 'submitted']) {
      const v = out[d];
      if (!v) continue;
      if (v.raw && !v['date-parts']) continue;
      const parts = (v['date-parts']?.[0] || []).map(Number).filter(n => Number.isFinite(n) && n > 0);
      if (!parts.length) { if (v.literal) out[d] = { literal: v.literal }; else delete out[d]; continue; }
      out[d] = { 'date-parts': [parts] };
      if (v.season) out[d].season = v.season;
      if (v.circa) out[d].circa = true;
    }
    out.type = out.type || 'webpage';
    if (out['event-title'] && !out.event) out.event = out['event-title'];
    return out;
  }

  async function prepare(styleName, lang) {
    const style = await loadStyle(styleName);
    // UK styles without a declared language (Cite Them Right Harvard, MHRA…) use British dates
    const british = /harvard|mhra|oscola|new-harts|cite-them-right/.test(style.name);
    const want = lang || style.defaultLocale || (british ? 'en-GB' : 'en-US');
    const code = await ensureLocale(want);
    if (code !== 'en-US') await ensureLocale('en-US');
    return { style, lang: code };
  }

  // Engines are expensive to build, so reuse them and just swap the items in.
  function engineFor(style, lang, items, { throwaway } = {}) {
    const key = `${style.name}|${lang}`;
    let entry = engines.get(key);
    if (!entry) {
      const holder = { map: new Map() };
      holder.engine = new CSL.Engine({ retrieveLocale, retrieveItem: id => holder.map.get(String(id)) }, style.xml, lang, true);
      entry = holder;
      if (!throwaway) {
        engines.set(key, entry);
        while (engines.size > 2) engines.delete(engines.keys().next().value);
      }
    } else { engines.delete(key); engines.set(key, entry); } // mark recently used
    entry.map = new Map(items.map(i => [String(i.id), i]));
    entry.engine.updateItems([]);
    entry.engine.updateItems([...entry.map.keys()]);
    return entry.engine;
  }

  const NP = /\[?NO_PRINTED_FORM\]?/g;
  // "p. s 9" / "p. [42]" -> "s 9" / "[42]" (legal pinpoints carry their own label)
  const cleanPin = h => String(h).replace(/\b(?:pp?\.)\s*(?=(?:ss?|pts?|schs?|regs?|rr?|cll?|arts?|divs?)\s|\[)/g, '');
  function inText(engine, style, cite, item) {
    let paren = engine.makeCitationCluster([cite]);
    if (/CSL STYLE ERROR/.test(paren)) paren = item?.title ? `(${esc(item.title)})` : '';
    let narrative = '';
    if (!style.isNote) {
      let a = engine.makeCitationCluster([{ ...cite, 'author-only': true }]).replace(NP, '').trim();
      const rest = engine.makeCitationCluster([{ ...cite, 'suppress-author': true }]).replace(NP, '').replace(/^\(\s*\)$|^\[\s*\]$/, '').trim();
      // Take the name from the parenthetical so a title standing in for the
      // author keeps its quotes or italics: “Photosynthesis” (2024)
      const inner = paren.replace(/^\(|\)$/g, ''), restInner = rest.replace(/^\(|\)$/g, '');
      if (a && !restInner && inner !== paren && !/\d/.test(inner)) a = inner; // MLA: (“Title”) -> “Title”
      else if (a && restInner && inner !== paren && inner.endsWith(restInner)) {
        const lead = inner.slice(0, -restInner.length).trim().replace(/,(?=(<\/i>)?$)/, '').replace(/,(”|’)(?=(<\/i>)?$)/, '$1').trim();
        if (lead) a = lead;
      }
      // Prose uses "and": "Ladds and Keating (2017)", never "Ladds & Keating (2017)"
      if (!(item?.author || []).some(n => /&/.test(n.literal || ''))) a = a.replace(/\s(?:&#38;|&amp;|&)\s/g, ' and ');
      if (a && a !== paren && !/CSL STYLE ERROR/.test(a)) narrative = rest ? `${a} ${rest}` : a;
    }
    const tidy = h => lowerTld(h).replace(/<\/i>(\s+)<i>/g, '$1');
    return { paren: tidy(paren), narrative: tidy(narrative) };
  }

  // Styles whose official CSL file doesn't apply a capitalisation rule its
  // manual requires. Titles are stored in sentence case (the CSL convention).
  const ordinal = n => `${n}${[, 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || [, 'st', 'nd', 'rd'][n % 100] || 'th'}`;

  // APA, MLA, Chicago, Harvard, IEEE… only describe US legal materials and say to
  // follow the local legal style for others — so Australian, UK and NZ Acts and
  // cases are written the AGLC way, as Australian university guides teach.
  const LEGAL_STYLE = /^(australian-guide-to-legal|oscola|bluebook|mcgill|new-zealand-law|cambridge-university-press-law)/;
  // US reporters: U.S., S. Ct., L. Ed. 2d, F., F.2d, F.3d, F.4th, F. Supp. 2d, F. App'x (with or without full stops)
  const US_REPORTER = /^(U\.?\s?S\.?|S\.?\s?Ct\.?|L\.?\s?Ed\.?(\s?2d)?|F\.?(\s?(2d|3d|4th))?|F\.?\s?Supp\.?(\s?(2d|3d))?|F\.?\s?App(?:'|’)x|United States Reports|Federal Reporter|Supreme Court Reporter)$/i;
  const isUS = item => /^(US|USA|U\.S\.|United States)$/i.test(String(item['container-title'] || '')) || US_REPORTER.test(String(item['container-title-short'] || item['container-title'] || '').trim());
  const esc = t => String(t).replace(/&/g, '&#38;').replace(/</g, '&#60;').replace(/>/g, '&#62;');
  // Title case shouldn't touch a web address in a name: "Merriam-Webster.com Dictionary", not ".Com"
  const lowerTld = t => String(t).replace(/(\p{L})\.(Com|Org|Net|Gov|Edu|Io|Ai)\b(?!\.\p{L})/gu, (m, a, b) => `${a}.${b.toLowerCase()}`);
  // "Brown v. Board of Education, 347 U.S. 483 (1954)"; "Smith v. Jones, 123 F.3d 456 (9th Cir. 1997)"
  function usCase(item, aglc) {
    const year = item.issued?.['date-parts']?.[0]?.[0];
    let rep = String(item['container-title-short'] || item['container-title'] || '');
    let name = item.title || '';
    let court = item.authority && !/^U\.?S\.?|Supreme Court/i.test(item.authority) ? item.authority : '';
    if (aglc) { rep = rep.replace(/\.(?=\S)/g, '').replace(/\./g, '').replace(/\b(F)(\d)/, '$1 $2'); name = name.replace(/\sv\.\s/, ' v '); court = court.replace(/\./g, ''); }
    const tail = `${item.volume ? `${item.volume} ` : ''}${rep}${item.page ? ` ${item.page}` : ''} (${court ? `${court}${aglc ? ',' : ''} ` : ''}${year || 'n.d.'})`;
    return { html: `<i>${esc(name)}</i>, ${esc(tail)}`, text: `${name}, ${tail}` };
  }
  // AGLC 4 has no patent rule; Australian law schools treat a patent like a report:
  // Lawrence Page, ‘Method for Node Ranking in a Linked Database’ (US Patent No 6,285,999, 4 September 2001)
  function aglcPatent(item) {
    const [y, mo, d] = item.issued?.['date-parts']?.[0] || [];
    const FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const people = item.author || [];
    const listed = people.map(n => n.literal || [n.family, n.given].filter(Boolean).join(', '));
    const natural = people.map(n => n.literal || [n.given, n.family].filter(Boolean).join(' '));
    const join = a => (a.length > 3 ? `${a[0]} et al` : a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : a[0] || '');
    const office = String(item.authority || '').replace(/\./g, '').replace(/^United States$/i, 'US');
    const tail = ` (${[`${office ? `${office} ` : ''}Patent No ${item.number}`, [d, mo && FULL[mo - 1], y].filter(Boolean).join(' ')].filter(Boolean).join(', ')})`;
    const title = `‘${titleCase(item.title || '')}’`;
    const bib = `${listed.length ? `${join(listed.length > 1 ? [listed[0], ...natural.slice(1)] : listed)}, ` : ''}${title}${tail}`;
    const note = `${natural.length ? `${join(natural)}, ` : ''}${title}${tail}`;
    return { html: esc(bib), text: bib, note: esc(note) };
  }

  function localLegal(item, style) {
    if (item.type === 'patent' && item.number && style && /^australian-guide-to-legal/.test(style.name)) return aglcPatent(item);
    if (item.type === 'legal_case' && isUS(item) && item.title) {
      if (style && /^(apa|chicago|turabian|bluebook)/.test(style.name)) return null; // these styles print US cases themselves
      return usCase(item, style && /^australian-guide-to-legal/.test(style.name));
    }
    if (!['legislation', 'bill', 'legal_case'].includes(item.type) || isUS(item)) return null;
    // A case known only by its neutral citation still prints as one: [1992] HCA 23
    if (!item.title && item.type === 'legal_case' && item.authority && item.number && item.issued) {
      const t = `[${item.issued['date-parts'][0][0]}] ${item.authority} ${item.number}`;
      return { html: esc(t), text: t };
    }
    if (!item.title) return null;
    const year = item.issued?.['date-parts']?.[0]?.[0];
    if (item.type === 'legal_case') {
      const report = item['container-title-short'] || item['container-title'];
      let rest = '';
      if (item.volume && report) rest = `(${year}) ${item.volume} ${report}${item.page ? ` ${item.page}` : ''}`;
      else if (report) rest = `[${year}] ${report}${item.page ? ` ${item.page}` : ''}`;
      else if (item.authority && item.number) rest = `[${year}] ${item.authority} ${item.number}`;
      else if (year) rest = `(${year})`;
      return { html: `<i>${esc(item.title)}</i>${rest ? ` ${esc(rest)}` : ''}`, text: `${item.title}${rest ? ` ${rest}` : ''}` };
    }
    const jur = item['container-title'] ? ` (${item['container-title']})` : '';
    const name = `${item.title}${year ? ` ${year}` : ''}`;
    return item.type === 'bill'
      ? { html: `${esc(name)}${esc(jur)}`, text: `${name}${jur}` }
      : { html: `<i>${esc(name)}</i>${esc(jur)}`, text: `${name}${jur}` };
  }

  const MINOR = new Set(['a', 'an', 'the', 'and', 'but', 'or', 'nor', 'for', 'so', 'yet', 'as', 'at', 'by', 'in', 'of', 'off', 'on', 'per', 'to', 'up', 'via', 'vs', 'v', 'with', 'from', 'into', 'over']);
  const titleCase = t => String(t).replace(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu, (word, idx, all) => {
    const before = all.slice(0, idx).trimEnd();
    if (/\p{Lu}.*\p{Lu}/u.test(word) || /\p{Ll}\p{Lu}/u.test(word)) return word;
    if (before && !/[:?!.—–-]$/.test(before) && MINOR.has(word.toLowerCase())) return word.toLowerCase();
    return word[0].toUpperCase() + word.slice(1);
  });
  // "World Health Organization" vs "World Health Organization" / "AIHW" / "who.int"
  const normOrg = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/^the\s+/, '')
    .replace(/\.(com|org|net|gov|edu|int)(\.[a-z]{2})?$/, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
  const acronym = s => String(s).split(/[\s-]+/).filter(w => w && !/^(of|and|the|for|on|in|&)$/i.test(w)).map(w => w[0]).join('').toLowerCase();
  const isAcronym = s => /^[A-Z]{2,8}$/.test(String(s || '').trim());
  function sameOrg(a, b) {
    if (!a || !b) return false;
    const x = normOrg(a), y = normOrg(b);
    if (!x || !y) return false;
    if (x === y) return true;
    // AIHW = Australian Institute of Health and Welfare; CDC = Centers for Disease Control (and Prevention)
    const [short, long] = isAcronym(a) ? [a, b] : isAcronym(b) ? [b, a] : [];
    return !!short && !isAcronym(long) && acronym(long).startsWith(short.trim().toLowerCase()) && short.trim().length >= 3;
  }

  // Descriptions MLA 9 doesn't put in Works Cited ("Video.", "Film.", "Song.")
  const MEDIA_LABEL = /^(film|movie|video|online video|song|album|track|music|audio|tv series episode|tv episode|television episode|tv series|television series|audio podcast episode|podcast episode|podcast|video podcast episode|radio broadcast)$/i;
  const SOCIAL_LABELS = { x: 'Post', twitter: 'Post', threads: 'Post', bluesky: 'Post', linkedin: 'Post', mastodon: 'Post', facebook: 'Status update', instagram: 'Photograph', tiktok: 'Video', reddit: 'Online forum post', youtube: 'Video' };
  const isAi = item => /generative ai|large language model/i.test(item.genre || '') && item.type === 'webpage';
  const mlaPress = p => String(p).replace(/\bUniversity of ([\p{L} .'’-]+?) Press\b/u, 'U of $1 P').replace(/\bUniversity Press\b/, 'UP');

  function styleFixes(style, item) {
    const apa = /^apa/.test(style.name), mla = /^modern-language/.test(style.name), aglc = /^australian-guide-to-legal/.test(style.name);
    item = { ...item };
    // Journal articles are never cited with the journal's handling editor (Crossref lists them)
    if (item.type === 'article-journal') delete item.editor;
    // nor are the section editors of news, magazine, blog or web pieces (The Conversation lists one)
    if (['article-newspaper', 'article-magazine', 'post-weblog', 'webpage', 'post'].includes(item.type)) delete item.editor;
    // "Wei-jie" -> "Wei-Jie" where the style uses initials, so it becomes W.-J. (APA) / WJ (Vancouver), not just W.
    const fullNames = /^(modern-language|chicago|turabian|australian-guide-to-legal|oscola|mhra|new-harts|bluebook|mcgill|society-of-biblical)/.test(style.name);
    if (!fullNames) for (const role of ['author', 'editor', 'translator', 'director', 'host', 'interviewer']) {
      if (item[role]?.some(n => /-\p{Ll}/u.test(n.given || ''))) item[role] = item[role].map(n => n.given ? { ...n, given: n.given.replace(/-(\p{Ll})/gu, (m, c) => `-${c.toUpperCase()}`) } : n);
    }
    // IEEE: a book series without a volume number only adds stray punctuation
    if (/^ieee/.test(style.name) && item['collection-title'] && !item['collection-number']) delete item['collection-title'];
    // IEEE has no artwork form; the medium would land after the access date
    if (/^ieee/.test(style.name) && item.type === 'graphic') delete item.medium;
    // A conference named the same as its proceedings is printed once
    const squash = v => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (item['event-title'] && item['container-title'] && (squash(item['container-title']).includes(squash(item['event-title'])) || squash(item['event-title']).includes(squash(item['container-title'])))) { delete item['event-title']; delete item.event; }
    // eLocators ("e0209899") are article numbers, not pages
    if (item.type === 'article-journal' && !item.number && /^e\d{3,}$/i.test(String(item.page || '').trim()) && (apa || mla)) { item.number = item.page; delete item.page; }

    // The same organisation as author and as publisher/website: APA, Harvard,
    // Chicago… print it once, as the author; MLA 9 skips the author instead
    const org = item.author?.length === 1 && item.author[0].literal;
    if (org) {
      const periodical = ['article-journal', 'article-magazine', 'article-newspaper'].includes(item.type);
      const dupContainer = sameOrg(org, item['container-title']), dupPublisher = sameOrg(org, item.publisher);
      if (mla || periodical) { if ((mla && (dupContainer || dupPublisher)) || (periodical && dupContainer)) delete item.author; }
      else {
        if (dupContainer && !/^(entry|chapter|paper-conference)/.test(item.type)) delete item['container-title'];
        if (dupPublisher) delete item.publisher;
      }
    }

    // AI chats (APA 2025: Company. (2025, October 2). Chat title [Generative AI chat]. Tool. URL)
    if (isAi(item)) {
      // No chat title: cite the tool itself — Company. (2025). ChatGPT (GPT-5) [Large language model]. URL
      if (!item.title) { item.title = item['container-title'] || 'Generative AI'; item.genre = 'Large language model'; delete item['container-title']; if (apa) item.type = 'software'; }
      if (item.version && item['container-title'] && !item['container-title'].includes(item.version)) item['container-title'] = `${item['container-title']} (${item.version})`;
      // MLA 9: the prompt is the title, and the tool isn't an author
      if (mla) { delete item.author; if (item._prompt) item.title = item._prompt; }
      if (/cite-them-right|harvard/.test(style.name) && item.author?.[0]?.literal) item.author = [{ literal: `${item.author[0].literal} ${item['container-title']?.replace(/\s*\(.*\)$/, '') || ''}`.trim() }];
    }
    if (apa) {
      // APA 7: [Post] on X, [Status update] on Facebook, [Video] on TikTok…
      const platform = String(item['container-title'] || '').toLowerCase().replace(/\s*\(.*\)$/, '');
      if (item.type === 'post' && !item.genre && SOCIAL_LABELS[platform]) item.genre = SOCIAL_LABELS[platform];
      // Podcasts are credited to the host: "Glass, I. (Host)."
      if (/podcast/i.test(`${item.medium || ''} ${item.genre || ''}`) && item.author?.length && !item.host) { item.host = item.author; delete item.author; }
      // APA 7 (10.6): a thesis not from a database or archive is "Unpublished"
      if (item.type === 'thesis' && item.genre && !item.URL && !item.DOI && !item.archive && !/unpublished/i.test(item.genre)) item.genre = `Unpublished ${item.genre[0].toLowerCase()}${item.genre.slice(1)}`;
      // Wikipedia: the permanent link to the version you read (APA 7, 10.3)
      if (item._permalink) item.URL = item._permalink;
      // APA 7 (10.16): museum artwork gives the museum's city, state and country, and [Painting] rather than the medium
      if (item.type === 'graphic' && item._archivePlaceFull) item['archive-place'] = item._archivePlaceFull;
      if (item.type === 'graphic' && item.genre && item.medium) delete item.medium;
      // APA 7 (10.9): "(ISO Standard No. 45001:2018)", "(AS/NZS Standard No. 4360:2004)"
      const std = item.type === 'standard' && String(item.number || '').match(/^((?:ISO|IEC|IEEE|AS|NZS|BS|EN|ASTM|ANSI|DIN)(?:\/(?:ISO|IEC|IEEE|NZS|TS|TR|ASTM|EN))*)\s+(\S.*)$/);
      if (std && !/\bno\.?\s/i.test(item.number)) item.number = `${std[1]} Standard No. ${std[2]}`;
    }
    // Software keeps its own spelling: pandas, ggplot2, scikit-learn
    if (item.type === 'software' && /^\p{Ll}/u.test(String(item.title || '')) && !/<span/.test(item.title)) item.title = `<span class="nocase">${item.title}</span>`;
    if (mla) {
      if (['motion_picture', 'broadcast', 'song', 'webpage', 'post'].includes(item.type)) {
        if (MEDIA_LABEL.test(String(item.genre || '').trim())) delete item.genre;
        if (MEDIA_LABEL.test(String(item.medium || '').trim())) delete item.medium;
      }
      if (/^season \d+, episode \d+$/i.test(String(item.number || ''))) item.number = String(item.number).toLowerCase();
      if (item.type === 'graphic' && /^(painting|photograph|sculpture|drawing|artwork|print|image)$/i.test(String(item.genre || ''))) delete item.genre;
      // A museum work seen online: Artist. Title. Year, Museum, City, URL (the medium would land after the access date)
      if (item.type === 'graphic' && item.archive) delete item.medium;
      // MLA 9 gives a city only for newspapers that need one
      if (item.type !== 'article-newspaper') delete item['publisher-place'];
      if (item.publisher) item.publisher = mlaPress(item.publisher);
      // Article numbers aren't part of an MLA entry
      if (item.type === 'article-journal') { if (item.number && (!item.page || String(item.page) === String(item.number))) delete item.page; delete item.number; }
      if (/^wikipedia$/i.test(String(item['container-title'] || '')) && !item.publisher) item.publisher = 'Wikimedia Foundation';
    }
    // Cite Them Right (2025): a web page is "Author (Year) Title of web page. Available at: URL" — no website name
    if (/cite-them-right/.test(style.name) && item.type === 'webpage' && item['container-title']) delete item['container-title'];
    if (/cite-them-right/.test(style.name)) {
      // A standard: "International Organization for Standardization (2022) ISO/IEC 27001:2022 Information security…"
      if (item.type === 'standard') { item.type = 'report'; if (item.number && item.title && !item.title.includes(item.number)) item.title = `${item.number} ${item.title}`; delete item.number; }
      // A patent: "Fredericks, F. (2012) Vinyl cleaning tool. UK Intellectual Property Office Patent no. GB2468906. Available at: …"
      if (item.type === 'patent' && item.number) { item.type = 'report'; item.genre = `${item.publisher ? `${item.publisher} ` : ''}Patent no.`; delete item.publisher; }
      // A program online: "Author (Year) Title (Version) [Computer program]. Available at: URL" (title and label added after)
      if (item.type === 'software' && item.URL) delete item.publisher;
    }
    if (/^(chicago|turabian)/.test(style.name)) {
      // Chicago 14.235: Gogh, Vincent van. 1889. The Starry Night. Oil on canvas. Museum of Modern Art, New York.
      if (item.type === 'graphic' && item.medium) delete item.genre;
      // A standard is dated by its year: "2022. Title. ISO/IEC 27001:2022."
      if (item.type === 'standard' && item.issued?.['date-parts']?.[0]?.[0]) item.issued = { 'date-parts': [[item.issued['date-parts'][0][0]]] };
      // An unsigned online dictionary entry is listed under the publisher: Merriam-Webster. n.d. "Resilience." In Merriam-Webster.com Dictionary.
      if (/^entry-(dictionary|encyclopedia)$/.test(item.type) && !item.author?.length && item.publisher && !style.isNote) { item.author = [{ literal: item.publisher }]; delete item.publisher; item.type = 'webpage'; }
      // Software: "pandas. 2026. pandas. Version 3.1.2. GitHub."
      if (item.type === 'software' && item.issued && !style.isNote) item.issued = { 'date-parts': [[item.issued['date-parts']?.[0]?.[0]].filter(Boolean)] };
    }
    // MLA 9: an organisation that wrote and published a report is listed once, as publisher
    if (mla && ['report', 'document', 'dataset'].includes(item.type) && item.author?.length === 1 && item.author[0].literal && !item.publisher) { item.publisher = item.author[0].literal; delete item.author; }
    if (aglc) {
      // AGLC 4 r 7.15–7.16: the document type goes in brackets — (Web Page, 1 May 2024), (Blog Post, …), (X, …)
      if (item.type === 'webpage' && !item.genre) item.genre = 'Web Page';
      if (item.type === 'post-weblog' && !item.genre) item.genre = 'Blog Post';
      // "(Catalogue No AUS 249, July 2024)", not "(No Cat. no. AUS 249 …)"
      if (/^cat(alogue)?\.?\s*no\.?\s*/i.test(String(item.number || ''))) { item.genre ||= 'Catalogue'; item.number = String(item.number).replace(/^cat(alogue)?\.?\s*no\.?\s*/i, ''); }
      // An encyclopedia entry with a named author reads like a chapter: ‘Entry’ in Editor (ed), Title (Publisher, edition, year)
      if (/^entry/.test(item.type) && item.author?.length && !item.author[0].literal) item.type = 'chapter';
      // r 7.6: Macquarie Dictionary (online at 1 May 2024) ‘word’ — the dictionary's name in title case
      if (/^entry-(dictionary|encyclopedia)$/.test(item.type) && item['container-title']) item['container-title'] = lowerTld(titleCase(item['container-title']));
      // A journal article is found by its DOI, not a database's landing page (PubMed, JSTOR)
      if (item.type === 'article-journal' && item.DOI && /pubmed|ncbi\.nlm|jstor\.org|europepmc|semanticscholar|scholar\.google/i.test(item.URL || '')) item.URL = `https://doi.org/${String(item.DOI).replace(/^https?:\/\/(dx\.)?doi\.org\//, '')}`;
      // Artworks and datasets online are internet materials (r 7.15): 'Title', Site (Painting, 1889) <URL>
      if (item.type === 'graphic' && item.URL) { item.genre = item.genre || 'Artwork'; if (item.archive && !item['container-title']) item['container-title'] = item.archive; item.type = 'webpage'; delete item.medium; }
      if (item.type === 'dataset' && item.URL && !item.number) { item.type = 'webpage'; item.genre = 'Web Page'; }
      // No standards rule: cite like a report — Title (ISO/IEC 27001:2022, 25 October 2022)
      if (item.type === 'standard') { item.type = 'report'; if (item.number) { item.genre = item.number; delete item.number; } }
      if (item.type === 'post') {
        item.genre = item['container-title'] || item.genre || 'Social Media Post';
        delete item['container-title'];
        item.type = 'webpage';
        // A post is quoted as written, never title-cased
        if (item.title) item.title = `<span class="nocase">${item.title}</span>`;
      }
    }

    // Acts: the style prints the year itself, so "Corporations Act 2001" + 2001 would double it
    const year = item.issued?.['date-parts']?.[0]?.[0];
    if (['legislation', 'bill'].includes(item.type) && year && item.title && new RegExp(`\\s${year}$`).test(item.title.trim())) item = { ...item, title: item.title.trim().replace(new RegExp(`\\s${year}$`), '') };
    // "3rd edition" typed by hand -> "3" (the style adds "3rd ed." / "3rd edn" itself)
    if (item.edition != null && item.edition !== '') { const e = tidyEdition(item.edition); if (e) item = { ...item, edition: e }; else { item = { ...item }; delete item.edition; } }
    // Worded editions are stored as "Rev. ed." / "Global ed."; Cite Them Right writes "edn", AGLC "rev ed"
    if (/ ed\.$/.test(String(item.edition || ''))) {
      if (/cite-them-right|harvard/.test(style.name)) item = { ...item, edition: item.edition.replace(/ ed\.$/, ' edn') };
      if (aglc) item = { ...item, edition: item.edition.replace(/^Rev\. ed\.$/, 'rev ed').replace(/\.$/, '') };
    }
    // AGLC 4 r 6.3: "2nd ed" (the style would print "2ⁿᵈ edn")
    if (/^australian-guide-to-legal/.test(style.name) && /^\d+$/.test(String(item.edition || ''))) item = { ...item, edition: `${ordinal(+item.edition)} ed` };
    // IEEE adds "arXiv:" itself
    if (/^ieee/.test(style.name) && /^arxiv:/i.test(String(item.number || ''))) item = { ...item, number: String(item.number).replace(/^arxiv:\s*/i, '') };
    // MLA dates speeches and performances by the event
    if (/^modern-language/.test(style.name) && item.type === 'speech' && item.issued && !item['event-date']) item = { ...item, 'event-date': item.issued };
    // IEEE: book, report and thesis titles are in Title Case (IEEE Reference Guide)
    if (/^ieee/.test(style.name) && ['book', 'report', 'thesis', 'manuscript'].includes(item.type) && item.title) return { ...item, title: titleCase(item.title) };
    return item;
  }

  async function format({ items, style: styleName = 'apa', lang }, opts = {}) {
    const { style, lang: code } = await prepare(styleName, lang);
    // Notes double as annotations in annotated-bibliography styles
    const annotated = /annotated/.test(style.name);
    const clean = items.map(i => sanitizeItem(styleFixes(style, { ...i, id: String(i.id), note: annotated && i._note ? i._note : i.note })));
    const meta = { name: style.name, title: style.title, isNote: style.isNote };
    if (!clean.length) return { style: meta, entries: [], params: {} };

    const engine = engineFor(style, code, clean, opts);
    engine.setOutputFormat('html');
    let params = {}, html = [];
    const hasBib = !!engine.bibliography;
    let bibFailed = false;
    if (hasBib) { const bib = engine.makeBibliography(); if (bib) [params, html] = bib; else bibFailed = true; }
    // citeproc lists every item in entry_ids but only outputs the ones the style
    // includes; the skipped ones come back as "bibliography_errors". Drop them so
    // each entry lines up with its own text.
    const skipped = new Set((params.bibliography_errors || []).map(e => String(e.itemID)));
    const ids = !hasBib ? clean.map(i => i.id)
      : bibFailed ? []
      : (params.entry_ids || []).map(x => String(x[0] ?? x)).filter(id => !skipped.has(id));
    if (hasBib && ids.length !== html.length) console.warn('citemyshi: bibliography alignment mismatch', ids.length, html.length);

    // Some sources are cited in-text only (APA personal communications, Chicago
    // notes-only sources) — still give them their in-text citation
    const outside = clean.map(i => i.id).filter(id => !ids.includes(id));
    const byId = new Map(clean.map(i => [i.id, i]));
    const rawById = new Map(items.map(i => [String(i.id), i]));
    const intext = {};
    for (const id of [...ids, ...outside]) {
      try { intext[id] = inText(engine, style, { id }, byId.get(id)); } catch { intext[id] = { paren: '', narrative: '' }; }
    }

    let text = [];
    if (hasBib) {
      engine.setOutputFormat('text');
      const tb = engine.makeBibliography();
      if (tb) text = tb[1];
    } else {
      // Note styles without a bibliography: the full note is the entry
      for (const id of ids) { html.push(`<div class="csl-entry">${intext[id].paren}</div>`); text.push(intext[id].paren.replace(/<[^>]+>/g, '')); }
    }

    return {
      style: meta,
      params: {
        hangingIndent: !!params.hangingindent,
        secondFieldAlign: params['second-field-align'] || false,
        lineSpacing: params.linespacing || 1,
        entrySpacing: params.entryspacing || 1,
        maxOffset: params.maxoffset || 0,
      },
      entries: [
        ...placeByTitle(ids.map((id, i) => fixLegal(style, clean, polish(style, byId.get(id), { id, html: (html[i] || '').trim(), text: decode((text[i] || '').trim()), intext: intext[id] }, rawById.get(id)))), byId, style),
        ...outside.map(id => fixLegal(style, clean, { id, html: '', text: '', intext: intext[id], inBibliography: false })),
      ],
    };
  }

  function fixLegal(style, clean, entry, locator) {
    if (LEGAL_STYLE.test(style.name) && !(/^australian-guide-to-legal/.test(style.name) && clean.find(i => i.id === entry.id && ((i.type === 'legal_case' && isUS(i)) || (i.type === 'patent' && i.number))))) return entry;
    const item = clean.find(i => i.id === entry.id);
    const legal = item && localLegal(item, style);
    if (!legal) return entry;
    const out = { ...entry };
    if (entry.html) {
      const margin = entry.html.match(/<div class="csl-left-margin">([\s\S]*?)<\/div>/);
      const stop = /^australian-guide-to-legal/.test(style.name) ? '' : '.'; // AGLC bibliography entries have no full stop
      out.html = margin ? `<div class="csl-entry"><div class="csl-left-margin">${margin[1]}</div><div class="csl-right-inline">${legal.html}${stop}</div></div>` : `<div class="csl-entry">${legal.html}${stop}</div>`;
      out.text = `${margin ? `${decode(margin[1].replace(/<[^>]+>/g, ''))} ` : ''}${legal.text}${stop}`;
    }
    // Numbered styles keep their [1]; author-date and note styles cite the Act/case itself
    const numbered = /^\s*(<[^>]+>)*[[(]?\d+[\])]?(<\/[^>]+>)*\s*$/.test(entry.intext?.paren || '');
    if (!numbered) {
      // Cases: ", 20" or ", [42]"; Acts: " s 9"
      const pin = !locator ? '' : item.type === 'legal_case' ? `, ${locator}` : ` ${locator}`;
      const us = item.type === 'legal_case' && isUS(item) && !/^australian-guide-to-legal/.test(style.name);
      const year = item.issued?.['date-parts']?.[0]?.[0];
      // US cases in text by name (MLA) or name and year (author-date styles), as Bluebook-based guides show
      const short = `<i>${esc(item.title || '')}</i>${/^modern-language/.test(style.name) ? '' : year ? `, ${year}` : ''}${esc(pin)}`;
      out.intext = style.isNote
        ? { paren: `${legal.note || legal.html}${esc(pin)}.`, narrative: '' }
        : us ? { paren: `(${short})`, narrative: `<i>${esc(item.title || '')}</i>${!/^modern-language/.test(style.name) && year ? ` (${year})` : ''}` }
        : { paren: `(${legal.html}${esc(pin)})`, narrative: `${legal.html}${esc(pin)}` };
    }
    return out;
  }

  // APA 9.47, MLA 9 and Harvard: a work listed by its title is alphabetised by the
  // first significant word — "The zebra effect" goes under Z, "A brief history" under B.
  // citeproc sorts on the whole title, so move those entries to where they belong.
  const LEADING = /^(the|a|an)\s+/i;
  const sortText = t => String(t || '').replace(/^[“‘"'\[(]+/, '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  function placeByTitle(entries, byId, style) {
    if (entries.length < 2 || entries.some(e => /^\s*(<[^>]+>)*[[(]?\d+[\])]?/.test(e.intext?.paren || '') && !/[a-z]/i.test(String(e.intext?.paren || '').replace(/<[^>]+>/g, '')))) return entries; // numbered
    if (LEGAL_STYLE.test(style.name)) return entries;
    const titleLed = e => { const it = byId.get(e.id); return it && !['legal_case', 'legislation', 'bill'].includes(it.type) && !['author', 'editor', 'director', 'host', 'composer'].some(r => it[r]?.length) && LEADING.test(sortText(e.text)); };
    const moving = entries.filter(titleLed);
    if (!moving.length) return entries;
    const rest = entries.filter(e => !moving.includes(e));
    // Keys for the entries that stay: "———." (same author again) shares the previous key
    let prev = '';
    const keyed = rest.map(e => { const k = /^[—–-]{2,}/.test(e.text) ? prev : sortText(e.text); prev = k; return { e, k }; });
    for (const e of moving) {
      const k = sortText(e.text).replace(LEADING, '');
      let at = keyed.findIndex(x => x.k.localeCompare(k, undefined, { sensitivity: 'base' }) > 0 && !/^[—–-]{2,}/.test(x.e.text));
      if (at < 0) at = keyed.length;
      keyed.splice(at, 0, { e, k });
    }
    return keyed.map(x => x.e);
  }

  // Finishing touches citeproc can't do from the style file alone
  const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function polish(style, item, entry, raw = item) {
    if (!item) return entry;
    let { html, text } = entry;
    // Never show the user a processor error: fall back to the bare essentials
    if (/CSL STYLE ERROR/.test(html) || /CSL STYLE ERROR/.test(text)) {
      const t = item.title || 'Untitled source';
      text = `${t}.${item.URL ? ` ${item.URL}` : ''}`;
      html = `<div class="csl-entry"><i>${esc(t)}</i>.${item.URL ? ` ${esc(item.URL)}` : ''}</div>`;
    }
    // AI chats in the styles whose manuals describe them differently from a web page
    if (/generative ai|large language model/i.test(raw.genre || '') && entry.html) {
      const [y, mo, d] = raw.issued?.['date-parts']?.[0] || [];
      const tool = String(raw['container-title'] || '').replace(/\s*\((.*)\)$/, '') || 'AI';
      const version = raw.version;
      const company = raw.author?.[0]?.literal || '';
      const url = raw.URL || '';
      const FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
      if (/^modern-language/.test(style.name)) {
        // MLA 9: "Describe the symbolism…" prompt. ChatGPT, GPT-5 version, OpenAI, 2 Oct. 2025, chatgpt.com/share/…
        const MON = ['Jan.', 'Feb.', 'Mar.', 'Apr.', 'May', 'June', 'July', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.'];
        const date = y ? [d, mo && MON[mo - 1], y].filter(Boolean).join(' ') : '';
        const what = raw._prompt ? `“${esc(raw._prompt.trim().replace(/[.\s]+$/, ''))}” prompt.` : `“${esc(raw.title || tool)}.”`;
        const rest = [`<i>${esc(tool)}</i>`, version && `${esc(version)} version`, company && esc(company), date, url && esc(url.replace(/^https?:\/\//, ''))].filter(Boolean).join(', ');
        html = `<div class="csl-entry">${what} ${rest}.</div>`;
        text = decode(html.replace(/<[^>]+>/g, ''));
      } else if (/cite-them-right|harvard/.test(style.name)) {
        // Cite Them Right: a personal communication — OpenAI ChatGPT (2025) ChatGPT response to Jane Smith, 2 October.
        const t = `${[company, tool].filter(Boolean).join(' ')} (${y || 'no date'}) ${tool} response to ${raw._receiver || 'the author'}${d && mo ? `, ${d} ${FULL[mo - 1]}` : ''}.`;
        html = `<div class="csl-entry">${esc(t)}</div>`; text = t;
      } else if (/^apa/.test(style.name) && !raw.title) {
        // APA cites the tool's version as "(GPT-5)", not "(Version GPT-5)"
        html = html.replace('(Version ', '('); text = text.replace('(Version ', '(');
      } else if (/^(chicago|turabian)/.test(style.name)) {
        // Chicago 18 (14.112): cited in a note or the text, not the bibliography
        const when = y ? `${mo ? `${FULL[mo - 1]} ${d ? `${d}, ` : ''}` : ''}${y}` : '';
        const cite = `Text generated by ${tool}${version ? ` (${version})` : ''}, ${company || 'unknown company'}${when ? `, ${when}` : ''}`;
        return { ...entry, html: '', text: '', inBibliography: false, intext: style.isNote ? { paren: `${esc(cite)}${url ? `, ${esc(url)}` : ''}.`, narrative: '' } : { paren: `(${esc(cite.replace(/^Text/, 'text'))})`, narrative: '' } };
      }
    }
    // Cite Them Right fills in what the CSL file leaves out for these types
    if (/cite-them-right/.test(style.name) && entry.html) {
      const FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
      const [y, mo, d] = raw.issued?.['date-parts']?.[0] || [];
      const dayMonth = d && mo ? `${d} ${FULL[mo - 1]}` : '';
      const person = n => n.literal || [n.given, n['non-dropping-particle'], n.family].filter(Boolean).join(' ');
      const add = (extra, before = /\.(<\/div>)?$/) => { if (!extra) return; html = html.replace(before, `${extra.startsWith(',') ? '' : '. '}${esc(extra.replace(/^,\s*/, ', '))}.$1`); text = text.replace(/\.$/, `${extra.startsWith(',') ? '' : '. '}${extra.replace(/^,\s*/, ', ')}.`); };
      if (raw.type === 'motion_picture' && raw.director?.length && !text.includes('Directed by')) {
        // Rear window (1954) Directed by Alfred Hitchcock. Paramount.
        const by = `Directed by ${raw.director.map(person).join(' and ')}`;
        html = html.replace(`(${y}).`, `(${y}) ${esc(by)}.`); text = text.replace(`(${y}).`, `(${y}) ${by}.`);
      }
      if (raw.type === 'broadcast' && !/podcast/i.test(`${raw.medium || ''} ${raw.genre || ''}`)) {
        // 'Episode' (2008) Programme, Season 4, Episode 5. Channel, 28 February.
        if (raw.number && !text.includes(raw.number)) { html = html.replace(/(<i>[^<]+<\/i>)\./, `$1, ${esc(raw.number)}.`); text = text.replace(new RegExp(`(${(raw['container-title'] || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})\\.`), `$1, ${raw.number}.`); }
        if (dayMonth && !text.includes(dayMonth)) add(`, ${dayMonth}`);
      }
      if (raw.type === 'interview' && raw.interviewer?.length && !/Interviewed by/.test(text)) add(`Interviewed by ${raw.interviewer.map(person).join(' and ')}${dayMonth ? `, ${dayMonth}` : ''}`);
      // Dali, S. (1958) Madonna [Oil on canvas]. Tate Gallery, London. Available at: … — the gallery comes before the link
      if (raw.type === 'graphic' && raw.archive && !text.includes(raw.archive)) {
        const where = [raw.archive, raw['archive-place']].filter(Boolean).join(', ');
        if (text.includes(' Available at: ')) { html = html.replace(' Available at: ', ` ${esc(where)}. Available at: `); text = text.replace(' Available at: ', ` ${where}. Available at: `); }
        else add(where);
      }
      if (raw.type === 'patent' && raw.number && !text.includes(raw.number)) add(`${raw.authority ? `${raw.authority} ` : ''}Patent ${raw.number}`);
      if (raw.type === 'manuscript' && raw.archive && !text.includes(raw.archive)) add(`${raw.genre && !text.includes(raw.genre) ? `${raw.genre}. ` : ''}${[raw.archive, raw.archive_location].filter(Boolean).join(', ')}`);
    }
    // Cite Them Right: pandas (2026) pandas (Version 3.1.2) [Computer program]. Available at: …
    if (/cite-them-right/.test(style.name) && raw.type === 'software' && raw.title) {
      const v = raw.version ? ` (Version ${raw.version})` : '';
      const strip = t => String(t).replace(/<[^>]+>/g, '');
      const t0 = strip(raw.title);
      if (text.includes(`‘${t0}’`)) {
        text = text.replace(`‘${t0}’.`, `${t0}${v} [Computer program].`).replace(`‘${t0}’`, `${t0}${v} [Computer program]`);
        html = html.replace(/(?:‘|&#8216;)([\s\S]*?)(?:’|&#8217;)\./, `<i>$1</i>${esc(v)} [Computer program].`);
      } else if (!text.includes('[Computer program]')) {
        html = html.replace(/(<\/i>)\./, `$1${esc(v)} [Computer program].`); text = text.replace(`${t0}.`, `${t0}${v} [Computer program].`);
      }
    }
    // Chicago: "Version 3.1.2", not "V. 3.1.2"; the release date isn't part of a software entry
    if (/^(chicago|turabian)/.test(style.name) && raw.type === 'software') {
      const fix = t => t.replace(/\bV\. (?=\d)/, 'Version ').replace(/, released(?: [A-Z][a-z]+ \d{1,2}(?:, \d{4})?)?\./, '.');
      html = fix(html); text = fix(text);
    }
    // IEEE: a date runs into "Accessed:" for some types ("Sep. 04, 2001 Accessed:")
    if (/^ieee/.test(style.name)) { html = html.replace(/(\d{4}) (Accessed:|\[Online\])/, '$1. $2'); text = text.replace(/(\d{4}) (Accessed:|\[Online\])/, '$1. $2'); }
    // IEEE: J. P. Wilkinson, "Nonlinear resonant circuit devices," U.S. Patent 3 624 125, Jul. 16, 1990.
    if (/^ieee/.test(style.name) && raw.type === 'patent' && raw.number && !/patent/i.test(text.split(raw.number)[0].slice(-20))) {
      const us = /^US/i.test(raw.number) || /united states|u\.s\./i.test(`${raw.authority || ''} ${raw.publisher || ''}`) || /\/patent\/US/i.test(raw.URL || '');
      const n = us && /^[\d,]+$/.test(String(raw.number)) ? String(raw.number).replace(/,/g, ' ') : String(raw.number);
      const lab = `${us ? 'U.S. Patent' : 'Patent'} ${n}`;
      html = html.replace(`,” ${esc(raw.number)},`, `,” ${esc(lab)},`); text = text.replace(`,” ${raw.number},`, `,” ${lab},`);
    }
    // MLA 9: "Patent no. AU2020104567", not a sentence starting "no."; a bare US number reads "U.S. Patent 6,285,999"
    if (/^modern-language/.test(style.name) && raw.type === 'patent') {
      if (text.includes('. no. ')) { html = html.replace('. no. ', '. Patent no. '); text = text.replace('. no. ', '. Patent no. '); }
      else if (raw.number) {
        const us = /^US/i.test(raw.number) || /united states|u\.s\./i.test(`${raw.authority || ''} ${raw.publisher || ''}`) || /\/patent\/US/i.test(raw.URL || '');
        const label = us && /^[\d,]+$/.test(String(raw.number)) ? 'U.S. Patent' : 'Patent';
        const re = new RegExp(`(\\.\\s)(${String(raw.number).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})([,.])`);
        html = html.replace(re, `$1${label} $2$3`); text = text.replace(re, `$1${label} $2$3`);
      }
    }
    // Title case shouldn't touch a web address in a name: "Merriam-Webster.com Dictionary", not ".Com"
    html = lowerTld(html); text = lowerTld(text);
    // "<i>Corporations Act</i> <i>2001</i>" -> one italic run, so the space is italic too when pasted
    html = html.replace(/<\/i>(\s+)<i>/g, '$1');
    // MLA 9 (5.96): URLs without http:// or https:// (DOIs keep https://doi.org/)
    if (/^modern-language/.test(style.name)) {
      const strip = s => s.replace(/\bhttps?:\/\/(?!(?:dx\.)?doi\.org\/)/g, '');
      html = strip(html); text = strip(text);
    }
    // Cite Them Right: an article number goes where the pages would ("Frontiers in Psychology, 11, article 1157"),
    // and an article with one is not a preprint
    if (/cite-them-right/.test(style.name) && item.type === 'article-journal' && item.number && !item.page) {
      const loc = item.volume ? `${item.volume}${item.issue ? `(${item.issue})` : ''}` : item.issue ? `(${item.issue})` : '';
      const fix = s => { s = s.replace(' [Preprint]', ''); return loc && s.includes(`${loc}.`) ? s.replace(`${loc}.`, `${loc}, article ${item.number}.`) : s; };
      html = fix(html); text = fix(text);
    }
    // APA 7 dates a Wikipedia entry by the version cited: (2019, December 4)
    if (/^apa/.test(style.name) && /^wikipedia$/i.test(item['container-title'] || '') && item.type === 'entry-encyclopedia') {
      const [y, m, d] = item.issued?.['date-parts']?.[0] || [];
      if (y && m && d) { const full = `(${y}, ${MONTH_NAMES[m - 1]} ${d})`; html = html.replace(`(${y})`, full); text = text.replace(`(${y})`, full); }
    }
    return { ...entry, html, text };
  }

  async function intextOne({ item, items, style: styleName = 'apa', lang, locator, label = 'page' }) {
    const { style, lang: code } = await prepare(styleName, lang);
    const clean = sanitizeItem(styleFixes(style, { ...item, id: String(item.id) }));
    // Cite it among the rest of the project so "2020a", initials and [7] match the reference list
    const others = (items || []).filter(i => String(i.id) !== clean.id).map(i => sanitizeItem(styleFixes(style, { ...i, id: String(i.id) })));
    const all = items?.length ? (items.some(i => String(i.id) === clean.id) ? (items.map(i => String(i.id) === clean.id ? clean : others.find(o => o.id === String(i.id)))) : [...others, clean]) : [clean];
    const engine = engineFor(style, code, all);
    engine.setOutputFormat('html');
    const cite = { id: clean.id };
    if (locator) { cite.locator = String(locator); cite.label = label; }
    const r = fixLegal(style, [clean], { id: clean.id, intext: inText(engine, style, cite, clean) }, locator);
    return { paren: cleanPin(r.intext.paren), narrative: cleanPin(r.intext.narrative), isNote: style.isNote };
  }

  // Several sources in one citation: "(Adams, 2019; Brown & Lee, 2020)", "[1], [4]".
  // The style decides the order (APA alphabetical, Harvard/Chicago by year…).
  async function clusterMany({ items, ids, style: styleName = 'apa', lang }) {
    const { style, lang: code } = await prepare(styleName, lang);
    const clean = items.map(i => sanitizeItem(styleFixes(style, { ...i, id: String(i.id) })));
    const byId = new Map(clean.map(i => [i.id, i]));
    const want = ids.map(String).filter(id => byId.has(id));
    const engine = engineFor(style, code, clean);
    engine.setOutputFormat('html');
    const legal = !LEGAL_STYLE.test(style.name) && want.some(id => localLegal(byId.get(id), style));
    if (!legal || style.isNote) return { paren: cleanPin(engine.makeCitationCluster(want.map(id => ({ id })))), isNote: style.isNote };
    // Acts and cases written AGLC-style can't go through the style: join each citation
    const parts = want.map(id => fixLegal(style, clean, { id, intext: inText(engine, style, { id }, byId.get(id)) }).intext.paren.replace(/^\(|\)$/g, ''));
    return { paren: `(${parts.join('; ')})`, isNote: false };
  }

  // A whole document's citations in order — this is what makes "Ibid", "(n 3)"
  // and short-form subsequent notes work, and numbers IEEE/Vancouver
  // references by first citation. citations: [{ id, items: [{ id, locator, label }] }]
  async function formatDocument({ items, style: styleName = 'apa', lang, citations = [], uncited = false }) {
    const { style, lang: code } = await prepare(styleName, lang);
    const clean = items.map(i => sanitizeItem(styleFixes(style, { ...i, id: String(i.id) })));
    const known = new Set(clean.map(i => i.id));
    const cits = citations
      .map((c, i) => ({ id: String(c.id || `c${i}`), items: (c.items || []).filter(x => known.has(String(x.id))) }))
      .filter(c => c.items.length)
      .map((c, i) => ({
        citationID: c.id,
        citationItems: c.items.map(x => {
          const ci = { id: String(x.id) };
          if (x.locator) { ci.locator = String(x.locator); ci.label = x.label || 'page'; }
          return ci;
        }),
        properties: { noteIndex: style.isNote ? i + 1 : 0 },
      }));
    const holder = { map: new Map(clean.map(i => [i.id, i])) };
    const engine = new CSL.Engine({ retrieveLocale, retrieveItem: id => holder.map.get(String(id)) }, style.xml, code, true);
    engine.setOutputFormat('html');
    const citedIds = new Set(cits.flatMap(c => c.citationItems.map(x => x.id)));
    const uncitedIds = uncited ? clean.map(i => i.id).filter(id => !citedIds.has(id)) : [];
    const out = cits.length ? engine.rebuildProcessorState(cits, 'html', uncitedIds) : (engine.updateItems(uncitedIds), []);
    const byId = new Map(out.map(([cid, , str]) => [cid, str]));
    const firstNote = new Map(); // item -> note number of its first full citation
    const chicago = /^(chicago|turabian)/.test(style.name);
    const formatted = cits.map((c, i) => {
      let html = byId.get(c.citationID) || '';
      // Australian/UK/NZ law in non-legal styles, the AGLC way: in full the first
      // time, then "Ibid" or a short form pointing back to the first note
      if (!LEGAL_STYLE.test(style.name) && c.citationItems.length === 1) {
        const ci = c.citationItems[0];
        const item = holder.map.get(ci.id);
        const legal = item && localLegal(item, style);
        if (legal && !/^\s*(<[^>]+>)*[[(]?\d+/.test(html)) {
          const prev = i > 0 && cits[i - 1].citationItems.length === 1 && cits[i - 1].citationItems[0].id === ci.id;
          const pin = !ci.locator ? '' : item.type === 'legal_case' ? `, ${ci.locator}` : ` ${ci.locator}`;
          // Chicago 18 prefers short notes to "Ibid."
          if (style.isNote && prev && !chicago) html = `Ibid${pin ? ` ${pin.replace(/^,\s*/, '')}` : ''}.`;
          else if (style.isNote && firstNote.has(ci.id)) {
            const short = `<i>${esc(item.title.replace(/\s+(Act|Regulations?|Bill)$/, ' $1'))}</i>`;
            html = chicago ? `${short}${pin.replace(/^\s(?=s)/, ', ')}.` : `${short} (n ${firstNote.get(ci.id)})${pin.replace(/^,\s*/, ' ')}.`;
          } else {
            const fixed = fixLegal(style, [item], { id: item.id, intext: { paren: html, narrative: '' } }, ci.locator);
            html = fixed.intext.paren;
          }
        }
      }
      if (style.isNote) for (const ci of c.citationItems) if (!firstNote.has(ci.id)) firstNote.set(ci.id, i + 1);
      html = cleanPin(html);
      return { id: c.citationID, note: style.isNote ? i + 1 : null, html, text: decode(html.replace(/<[^>]+>/g, '')) };
    });
    let entries = [];
    if (engine.bibliography && (cits.length || uncitedIds.length)) {
      const bib = engine.makeBibliography();
      if (bib) {
        const [params, html] = bib;
        const skipped = new Set((params.bibliography_errors || []).map(e => String(e.itemID)));
        const ids = (params.entry_ids || []).map(x => String(x[0] ?? x)).filter(id => !skipped.has(id));
        engine.setOutputFormat('text');
        const text = engine.makeBibliography()?.[1] || [];
        const rawById = new Map(items.map(i => [String(i.id), i]));
        entries = ids.map((id, k) => fixLegal(style, clean, polish(style, holder.map.get(id), { id, html: (html[k] || '').trim(), text: decode((text[k] || '').trim()), intext: { paren: '', narrative: '' } }, rawById.get(id))));
        if (!/citation-number/.test(style.xml)) entries = placeByTitle(entries, holder.map, style);
      }
    }
    return { style: { name: style.name, title: style.title, isNote: style.isNote }, citations: formatted, entries };
  }

  async function styleInfo({ style: name }) {
    const s = await loadStyle(name);
    return { name: s.name, title: s.title, isNote: s.isNote, defaultLocale: s.defaultLocale };
  }

  const OPS = {
    format: args => format(args),
    // Style-picker previews: don't let them push the project's engine out of the cache
    sample: args => format(args, { throwaway: true }),
    intext: intextOne,
    cluster: clusterMany,
    document: formatDocument,
    styleInfo,
  };

  return OPS;
}

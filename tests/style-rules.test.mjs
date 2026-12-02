// Rules from the style manuals that the official CSL files leave to the writer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatter, ITEMS } from './helpers.mjs';

const plain = h => h.replace(/<[^>]+>/g, '').replace(/&#38;/g, '&').replace(/&#60;/g, '<').replace(/&#62;/g, '>');
const one = async (style, item) => (await formatter.format({ items: [{ id: 'x', ...item }], style })).entries[0];
const d = (...p) => ({ 'date-parts': [p] });

test('narrative citations say "and", parentheses keep "&" (APA 8.17)', async () => {
  const e = (await formatter.format({ items: [ITEMS.two], style: 'apa' })).entries[0];
  assert.equal(plain(e.intext.paren), '(Ladds & Keating, 2017)');
  assert.equal(plain(e.intext.narrative), 'Ladds and Keating (2017)');
  const org = await one('apa', { type: 'report', title: 'Annual report', author: [{ literal: 'Johnson & Johnson' }], issued: d(2020) });
  assert.equal(plain(org.intext.narrative), 'Johnson & Johnson (2020)');
});

test('a title standing in for the author keeps its quotes or italics in narrative citations', async () => {
  const e = await one('apa', { type: 'entry-encyclopedia', title: 'Photosynthesis', 'container-title': 'Encyclopaedia Britannica', issued: d(2024) });
  assert.equal(plain(e.intext.narrative), '“Photosynthesis” (2024)');
  const w = await one('apa', { type: 'webpage', title: 'Climate change', 'container-title': 'Some site', URL: 'https://example.org' });
  assert.equal(w.intext.narrative, '<i>Climate Change</i> (n.d.)');
  const m = await one('modern-language-association', { type: 'webpage', title: 'Assessment guidelines', 'container-title': 'Monash University', issued: d(2024) });
  assert.equal(plain(m.intext.narrative), '“Assessment Guidelines”');
});

test('an organisation that is author and publisher is printed once', async () => {
  const data = { type: 'dataset', title: 'Australian rainfall observations', author: [{ literal: 'Bureau of Meteorology' }], publisher: 'Bureau of Meteorology', issued: d(2021), URL: 'http://www.bom.gov.au/climate/data' };
  assert.equal((await one('apa', data)).text, 'Bureau of Meteorology. (2021). Australian rainfall observations [Data set]. http://www.bom.gov.au/climate/data');
  // MLA 9 skips the author instead
  assert.equal((await one('modern-language-association', data)).text, '“Australian Rainfall Observations.” Bureau of Meteorology, 2021, www.bom.gov.au/climate/data.');
  // Acronyms count: AIHW is the Australian Institute of Health and Welfare
  const report = { type: 'report', title: 'Mental health of young Australians', author: [{ literal: 'Australian Institute of Health and Welfare' }], publisher: 'AIHW', issued: d(2023) };
  assert.equal((await one('apa', report)).text, 'Australian Institute of Health and Welfare. (2023). Mental health of young Australians.');
  const page = { type: 'webpage', title: 'Climate change', author: [{ literal: 'World Health Organization' }], 'container-title': 'World Health Organization', issued: d(2023, 10, 12), URL: 'https://www.who.int/news-room/fact-sheets/detail/climate-change-and-health' };
  assert.equal((await one('apa', page)).text, 'World Health Organization. (2023, October 12). Climate change. https://www.who.int/news-room/fact-sheets/detail/climate-change-and-health');
  assert.equal((await one('modern-language-association', page)).text, '“Climate Change.” World Health Organization, 12 Oct. 2023, www.who.int/news-room/fact-sheets/detail/climate-change-and-health.');
});

test('MLA 9: URLs without https://, DOIs as https://doi.org/, “UP” for university presses', async () => {
  const j = (await formatter.format({ items: [ITEMS.journal, ITEMS.web], style: 'modern-language-association' })).entries;
  assert.match(j.find(e => e.id === 'j').text, /https:\/\/doi\.org\/10\.1038\/nature14539\.$/);
  assert.match(j.find(e => e.id === 'w').text, /, www\.healthline\.com\//);
  const b = await one('modern-language-association', { type: 'book', title: 'The structure of scientific revolutions', author: [{ given: 'Thomas S.', family: 'Kuhn' }], publisher: 'University of Chicago Press', 'publisher-place': 'Chicago', issued: d(1962) });
  assert.equal(b.text, 'Kuhn, Thomas S. The Structure of Scientific Revolutions. U of Chicago P, 1962.');
  const o = await one('modern-language-association', { type: 'book', title: 'Pride and prejudice', author: [{ given: 'Jane', family: 'Austen' }], publisher: 'Oxford University Press', issued: d(2008) });
  assert.match(o.text, /Oxford UP, 2008\.$/);
});

test('MLA 9 leaves out media labels and article numbers', async () => {
  const v = await one('modern-language-association', { type: 'webpage', genre: 'Video', title: 'The power of vulnerability', author: [{ literal: 'TED' }], 'container-title': 'YouTube', issued: d(2011, 1, 3), URL: 'https://www.youtube.com/watch?v=iCvmsMzlF7o' });
  assert.equal(v.text, 'TED. “The Power of Vulnerability.” YouTube, 3 Jan. 2011, www.youtube.com/watch?v=iCvmsMzlF7o.');
  const f = await one('modern-language-association', { type: 'motion_picture', genre: 'Film', title: 'Parasite', director: [{ given: 'Joon-ho', family: 'Bong' }], publisher: 'CJ Entertainment', issued: d(2019) });
  assert.equal(f.text, 'Parasite. Directed by Joon-ho Bong, CJ Entertainment, 2019.');
  const plos = { type: 'article-journal', title: 'Body ownership increases the interference between observed and executed movements', author: [{ given: 'Dalila', family: 'Burin' }], editor: [{ given: 'Cosimo', family: 'Urgesi' }], 'container-title': 'PLOS ONE', volume: '14', issue: '1', page: 'e0209899', issued: d(2019, 1, 3), DOI: '10.1371/journal.pone.0209899' };
  const m = await one('modern-language-association', plos);
  assert.equal(m.text, 'Burin, Dalila. “Body Ownership Increases the Interference between Observed and Executed Movements.” PLOS ONE, vol. 14, no. 1, Jan. 2019, https://doi.org/10.1371/journal.pone.0209899.');
  // APA 7: "Article e0209899"; nobody prints the journal's handling editor
  assert.equal((await one('apa', plos)).text, 'Burin, D. (2019). Body ownership increases the interference between observed and executed movements. PLOS ONE, 14(1), Article e0209899. https://doi.org/10.1371/journal.pone.0209899');
});

test('APA 7 labels for social media posts and podcast hosts', async () => {
  const x = await one('apa', { type: 'post', title: 'We are excited to announce new findings', author: [{ literal: 'CSIRO [@CSIRO]' }], 'container-title': 'X', issued: d(2024, 2, 1), URL: 'https://x.com/CSIRO/status/1' });
  assert.match(x.text, /\[Post\]\. X\. https/);
  const fb = await one('apa', { type: 'post', title: 'Big news today', author: [{ literal: 'NASA' }], 'container-title': 'Facebook', issued: d(2024, 2, 1), URL: 'https://facebook.com/x' });
  assert.match(fb.text, /\[Status update\]\. Facebook\./);
  const pod = await one('apa', { type: 'broadcast', medium: 'Audio podcast episode', title: 'Amusement park', author: [{ given: 'Ira', family: 'Glass' }], 'container-title': 'This American Life', number: '443', publisher: 'WBEZ Chicago', issued: d(2011, 8, 12) });
  assert.equal(pod.text, 'Glass, I. (Host). (2011, August 12). Amusement park (No. 443) [Audio podcast episode]. In This American Life. WBEZ Chicago.');
});

test('APA 7 theses: university inside the brackets when published, "Unpublished" otherwise', async () => {
  const t = { type: 'thesis', title: 'Coastal erosion under changing climates', author: [{ given: 'Priya', family: 'Nair' }], genre: 'Doctoral dissertation', publisher: 'University of Melbourne', issued: d(2021) };
  assert.equal((await one('apa', { ...t, URL: 'https://minerva-access.unimelb.edu.au/items/1' })).text, 'Nair, P. (2021). Coastal erosion under changing climates [Doctoral dissertation, University of Melbourne]. https://minerva-access.unimelb.edu.au/items/1');
  assert.equal((await one('apa', t)).text, 'Nair, P. (2021). Coastal erosion under changing climates [Unpublished doctoral dissertation]. University of Melbourne.');
});

test('APA 7 Wikipedia entries: full date and the permanent link', async () => {
  const w = await one('apa', { type: 'entry-encyclopedia', title: 'Oil painting', 'container-title': 'Wikipedia', issued: d(2019, 12, 4), URL: 'https://en.wikipedia.org/wiki/Oil_painting', _permalink: 'https://en.wikipedia.org/w/index.php?title=Oil_painting&oldid=929802398' });
  assert.equal(w.text, 'Oil painting. (2019, December 4). In Wikipedia. https://en.wikipedia.org/w/index.php?title=Oil_painting&oldid=929802398');
  const m = await one('modern-language-association', { type: 'entry-encyclopedia', title: 'Oil painting', 'container-title': 'Wikipedia', issued: d(2019, 12, 4), URL: 'https://en.wikipedia.org/wiki/Oil_painting' });
  assert.equal(m.text, '“Oil Painting.” Wikipedia, Wikimedia Foundation, 4 Dec. 2019, en.wikipedia.org/wiki/Oil_painting.');
});

test('AGLC 4: (Web Page, …), (Blog Post, …) and social media posts as written', async () => {
  const w = await one('australian-guide-to-legal-citation', ITEMS.web);
  assert.match(w.text, /\(Web Page, 12 May 2023\)/);
  const b = await one('australian-guide-to-legal-citation', { type: 'post-weblog', title: 'Software 2.0', author: [{ given: 'Andrej', family: 'Karpathy' }], 'container-title': 'Medium', issued: d(2017, 11, 11), URL: 'https://karpathy.medium.com/software-2-0' });
  assert.match(b.text, /\(Blog Post, 11 November 2017\)/);
  const x = await one('australian-guide-to-legal-citation', { type: 'post', title: 'We are excited to announce new findings', author: [{ literal: 'CSIRO' }], 'container-title': 'X', issued: d(2024, 2, 1), URL: 'https://x.com/CSIRO/status/1' });
  assert.equal(x.text, 'CSIRO, ‘We are excited to announce new findings’ (X, 1 February 2024) <https://x.com/CSIRO/status/1>');
});

test('in-text citations match the reference list: 2020a/2020b and IEEE numbers', async () => {
  const s = (id, title) => ({ id, type: 'article-journal', title, author: [{ family: 'Smith', given: 'Jane' }], 'container-title': 'Journal of Tests', issued: d(2020) });
  const items = [ITEMS.journal, ITEMS.book, s('s1', 'First study'), s('s2', 'Second study')];
  const apa = await formatter.intext({ item: items[3], items, style: 'apa', locator: '12' });
  assert.equal(apa.paren, '(Smith, 2020b, p. 12)');
  const ieee = await formatter.intext({ item: items[3], items, style: 'ieee', locator: '12' });
  assert.equal(ieee.paren, '[4, p. 12]');
});

test('a source the style cannot print never shows a processor error', async () => {
  for (const style of ['apa', 'modern-language-association', 'harvard-cite-them-right']) {
    const e = await one(style, { type: 'legal_case', number: '23', authority: 'HCA', issued: d(1992), URL: 'https://www.austlii.edu.au/x' });
    assert.doesNotMatch(`${e.text} ${e.intext.paren}`, /CSL STYLE ERROR/, style);
  }
});

test('titles starting with A, An or The are alphabetised by the next word', async () => {
  const items = [
    { id: 'z', type: 'webpage', title: 'The zebra effect', issued: d(2020), URL: 'https://a.org' },
    { id: 'c', type: 'webpage', title: 'The cat question', issued: d(2020), URL: 'https://c.org' },
    { id: 's', type: 'book', title: 'Mammals', author: [{ family: 'Smith', given: 'Jane' }], issued: d(2019), publisher: 'X' },
    { id: 'd', type: 'book', title: 'Dogs', author: [{ family: 'Davis', given: 'Al' }], issued: d(2010), publisher: 'X' },
  ];
  const r = await formatter.format({ items, style: 'apa' });
  assert.deepEqual(r.entries.map(e => e.id), ['c', 'd', 's', 'z']);
  const ieee = await formatter.format({ items, style: 'ieee' });
  assert.deepEqual(ieee.entries.map(e => e.id), ['z', 'c', 's', 'd']); // numbered: citation order
});

test('several sources in one citation, ordered the way each style wants', async () => {
  const items = [ITEMS.journal, ITEMS.book, ITEMS.two];
  const plainP = async style => plain((await formatter.cluster({ items, ids: ['t', 'j', 'b'], style })).paren);
  assert.equal(await plainP('apa'), '(Austen, 2003; Ladds & Keating, 2017; LeCun et al., 2015)');
  assert.equal(await plainP('harvard-cite-them-right'), '(Austen, 2003; LeCun, Bengio and Hinton, 2015; Ladds and Keating, 2017)');
  assert.equal(await plainP('ieee'), '[1], [2], [3]');
});

test('AI chats: APA 2025, MLA prompt, Cite Them Right personal communication, Chicago notes only', async () => {
  const ai = { type: 'webpage', genre: 'Generative AI chat', title: 'Themes in Frankenstein', author: [{ literal: 'OpenAI' }], 'container-title': 'ChatGPT', version: 'GPT-5', issued: d(2025, 10, 2), URL: 'https://chatgpt.com/share/abc123', _prompt: 'Describe the main themes of Frankenstein', _receiver: 'Jane Smith' };
  assert.equal((await one('apa', ai)).text, 'OpenAI. (2025, October 2). Themes in Frankenstein [Generative AI chat]. ChatGPT (GPT-5). https://chatgpt.com/share/abc123');
  assert.equal((await one('modern-language-association', ai)).text, '“Describe the main themes of Frankenstein” prompt. ChatGPT, GPT-5 version, OpenAI, 2 Oct. 2025, chatgpt.com/share/abc123.');
  assert.equal((await one('harvard-cite-them-right', ai)).text, 'OpenAI ChatGPT (2025) ChatGPT response to Jane Smith, 2 October.');
  const c = await one('chicago-notes-bibliography', ai);
  assert.equal(c.inBibliography, false);
  assert.equal(plain(c.intext.paren), 'Text generated by ChatGPT (GPT-5), OpenAI, October 2, 2025, https://chatgpt.com/share/abc123.');
});

test('Cite Them Right: films, TV episodes, interviews, artworks and patents keep their details', async () => {
  const film = await one('harvard-cite-them-right', { type: 'motion_picture', genre: 'Film', title: 'Parasite', director: [{ given: 'Joon-ho', family: 'Bong' }], publisher: 'CJ Entertainment', issued: d(2019) });
  assert.match(film.text, /\(2019\) Directed by Joon-ho Bong\./);
  const tv = await one('harvard-cite-them-right', { type: 'broadcast', medium: 'TV series episode', title: 'The constant', 'container-title': 'Lost', number: 'Season 4, Episode 5', publisher: 'ABC', issued: d(2008, 2, 28) });
  assert.match(tv.text, /Lost, Season 4, Episode 5\. ABC, 28 February\./);
  const art = await one('harvard-cite-them-right', { type: 'graphic', title: 'The starry night', author: [{ given: 'Vincent', family: 'Gogh', 'non-dropping-particle': 'van' }], medium: 'Oil on canvas', archive: 'Museum of Modern Art', 'archive-place': 'New York', issued: d(1889) });
  assert.match(art.text, /Museum of Modern Art, New York\.$/);
  const pat = await one('modern-language-association', { type: 'patent', title: 'Method for detecting coral bleaching', author: [{ given: 'Li', family: 'Wang' }], number: 'AU2020104567', authority: 'IP Australia', issued: d(2021, 6, 3) });
  assert.match(pat.text, /Patent no\. AU2020104567/);
});

test('Cite Them Right (2025 guide): article numbers and online reports', async () => {
  const f = await one('harvard-cite-them-right', { type: 'article-journal', title: 'A review of flipped classroom and cooperative learning method within the context of Vygotsky theory', author: [{ given: 'Derya Girgin', family: 'Erbil' }], 'container-title': 'Frontiers in Psychology', volume: '11', number: '1157', issued: d(2020), DOI: '10.3389/fpsyg.2020.01157' });
  assert.match(f.text, /Frontiers in Psychology, 11, article 1157\. Available at:/);
  const r = await one('harvard-cite-them-right', { type: 'report', title: 'Australia’s health 2024: In brief', author: [{ literal: 'Australian Institute of Health and Welfare' }], number: 'Cat. no. AUS 249', issued: d(2024, 7, 2), URL: 'https://www.aihw.gov.au/reports/australias-health/australias-health-2024-in-brief', accessed: d(2026, 12, 1) });
  assert.equal(r.text, 'Australian Institute of Health and Welfare (2024) Australia’s health 2024: In brief. Cat. no. AUS 249. Available at: https://www.aihw.gov.au/reports/australias-health/australias-health-2024-in-brief (Accessed: 1 December 2026).');
});

test('MLA 9: an organisation’s own report lists it once, as publisher', async () => {
  const r = await one('modern-language-association', { type: 'report', title: 'Australia’s health 2024: In brief', author: [{ literal: 'Australian Institute of Health and Welfare' }], number: 'Cat. no. AUS 249', issued: d(2024, 7, 2), URL: 'https://www.aihw.gov.au/reports/x' });
  assert.match(r.text, /^Australia’s Health 2024: In Brief\. .*Australian Institute of Health and Welfare, 2 July 2024/);
});

test('APA: an AI tool cited without a chat is dated by year', async () => {
  const t = await one('apa', { type: 'webpage', genre: 'Generative AI chat', author: [{ literal: 'OpenAI' }], 'container-title': 'ChatGPT', version: 'GPT-5', issued: d(2026, 12, 1), URL: 'https://chatgpt.com' });
  assert.equal(t.text, 'OpenAI. (2026). ChatGPT (GPT-5) [Large language model]. https://chatgpt.com');
});

test('hyphenated given names keep both initials (APA W.-J., Vancouver WJ) but stay as written in full-name styles', async () => {
  const g = { type: 'article-journal', title: 'Clinical characteristics of coronavirus disease 2019 in China', author: [{ family: 'Guan', given: 'Wei-jie' }, { family: 'Ni', given: 'Zheng-yi' }], 'container-title': 'New England Journal of Medicine', 'container-title-short': 'N Engl J Med', volume: '382', issue: '18', page: '1708-1720', issued: d(2020, 4, 30) };
  assert.match((await one('apa', g)).text, /^Guan, W\.-J\., & Ni, Z\.-Y\. \(2020\)/);
  assert.match((await one('nlm-citation-sequence', g)).text, /^1\. Guan WJ, Ni ZY\./);
  assert.match((await one('modern-language-association', g)).text, /^Guan, Wei-jie, and Zheng-yi Ni\./);
});

test('AGLC: reported AustLII cases, catalogue numbers, authored encyclopedia entries; IEEE book series', async () => {
  const { legalFromPage } = await import('../server/legal.js');
  const mabo = legalFromPage('https://www.austlii.edu.au/cgi-bin/viewdoc/au/cases/cth/HCA/1992/23.html', 'Mabo v Queensland (No 2) ("Mabo case") [1992] HCA 23; (1992) 175 CLR 1 (3 June 1992)');
  assert.equal((await one('australian-guide-to-legal-citation', mabo)).text, 'Mabo v Queensland (No 2) (1992) 175 CLR 1');
  const r = await one('australian-guide-to-legal-citation', { type: 'report', title: 'Australia’s health 2024: In brief', author: [{ literal: 'Australian Institute of Health and Welfare' }], number: 'Cat. no. AUS 249', issued: d(2024, 7, 2), URL: 'https://www.aihw.gov.au/x' });
  assert.match(r.text, /\(Catalogue No AUS 249, 2 July 2024\)/);
  const sep = await one('australian-guide-to-legal-citation', { type: 'entry-encyclopedia', title: 'Consequentialism', author: [{ family: 'Sinnott-Armstrong', given: 'Walter' }], editor: [{ family: 'Zalta', given: 'Edward N.' }], 'container-title': 'The Stanford encyclopedia of philosophy', publisher: 'Metaphysics Research Lab, Stanford University', issued: d(2023, 10, 4) });
  assert.match(sep.text, /^Sinnott-Armstrong, Walter, ‘Consequentialism’ in Edward N Zalta \(ed\), The Stanford Encyclopedia of Philosophy \(Metaphysics Research Lab/);
  const ch = await one('ieee', { type: 'chapter', title: 'End-to-end object detection with transformers', author: [{ family: 'Carion', given: 'Nicolas' }], 'container-title': 'Computer vision – ECCV 2020', 'collection-title': 'Lecture Notes in Computer Science', publisher: 'Springer', 'publisher-place': 'Cham', page: '213-229', issued: d(2020) });
  assert.doesNotMatch(ch.text, /\. ,/);
});

test('a DOI answered in Crossref’s own record format is cleaned up the same way', async () => {
  const { crossrefToCsl } = await import('../server/lookup.js');
  // what doi.org content negotiation now returns for Crossref DOIs
  const raw = { type: 'journal-article', title: 'Body ownership', 'container-title': 'PLOS ONE', page: 'e0209899', volume: '14', issue: '1', DOI: '10.1371/journal.pone.0209899', author: [{ given: 'Dalila', family: 'Burin', sequence: 'first', affiliation: [] }], editor: [{ given: 'Cosimo', family: 'Urgesi', sequence: 'first' }], issued: { 'date-parts': [[2019, 1, 3]] } };
  const it = crossrefToCsl(raw);
  assert.equal(it.type, 'article-journal');
  assert.equal(it.editor, undefined);
  assert.equal(it.number, 'e0209899');
});

test('patents, standards, artworks, software and dictionaries in each style', async () => {
  const pat = { type: 'patent', title: 'Method for node ranking in a linked database', author: [{ given: 'Lawrence', family: 'Page' }], authority: 'U.S.', publisher: 'U.S. Patent and Trademark Office', number: '6,285,999', issued: d(2001, 9, 4), URL: 'https://patents.google.com/patent/US6285999B1/en' };
  assert.match((await one('modern-language-association', pat)).text, /Database\. U\.S\. Patent 6,285,999, U\.S\. Patent and Trademark Office, 4 Sept\. 2001/);
  assert.match((await one('harvard-cite-them-right', pat)).text, /^Page, L\. \(2001\) Method for node ranking in a linked database\. U\.S\. Patent and Trademark Office Patent no\. 6,285,999\. Available at:/);
  assert.match((await one('ieee', pat)).text, /database,” U\.S\. Patent 6 285 999, Sep\. 04, 2001\. \[Online\]/);
  const ag = await one('australian-guide-to-legal-citation', pat);
  assert.equal(ag.text, 'Page, Lawrence, ‘Method for Node Ranking in a Linked Database’ (US Patent No 6,285,999, 4 September 2001)');
  assert.equal(plain(ag.intext.paren), 'Lawrence Page, ‘Method for Node Ranking in a Linked Database’ (US Patent No 6,285,999, 4 September 2001).');

  const iso = { type: 'standard', title: 'Information security, cybersecurity and privacy protection — Information security management systems — Requirements', author: [{ literal: 'International Organization for Standardization' }], number: 'ISO/IEC 27001:2022', issued: d(2022, 10, 25), URL: 'https://www.iso.org/standard/27001' };
  assert.match((await one('apa', iso)).text, /Requirements \(ISO\/IEC Standard No\. 27001:2022\)\. https/);
  assert.match((await one('harvard-cite-them-right', iso)).text, /\(2022\) ISO\/IEC 27001:2022 Information security, cybersecurity/);
  assert.match((await one('australian-guide-to-legal-citation', iso)).text, /Requirements \(ISO\/IEC 27001:2022, 25 October 2022\)/);

  const art = { type: 'graphic', title: 'The starry night', author: [{ given: 'Vincent', family: 'Gogh', 'non-dropping-particle': 'van' }], issued: d(1889), genre: 'Painting', medium: 'Oil on canvas', archive: 'Museum of Modern Art', 'archive-place': 'New York', _archivePlaceFull: 'New York, NY, United States', URL: 'https://www.moma.org/collection/works/79802' };
  assert.equal((await one('apa', art)).text, 'van Gogh, V. (1889). The starry night [Painting]. Museum of Modern Art, New York, NY, United States. https://www.moma.org/collection/works/79802');
  assert.match((await one('harvard-cite-them-right', art)).text, /The starry night \[Oil on canvas\]\. Museum of Modern Art, New York\. Available at:/);
  assert.match((await one('chicago-author-date', art)).text, /^Gogh, Vincent van\. 1889\. The Starry Night\. Oil on canvas\. Museum of Modern Art, New York\./);

  const sw = { type: 'software', title: 'pandas', author: [{ literal: 'pandas' }], version: '3.1.2', publisher: 'GitHub', issued: d(2026, 11, 30), URL: 'https://github.com/pandas-dev/pandas' };
  assert.match((await one('apa', sw)).text, /^pandas\. \(2026\)\. pandas \(Version 3\.1\.2\) \[Computer software\]\. GitHub\./);
  assert.match((await one('modern-language-association', sw)).text, /^pandas\. pandas\. Version 3\.1\.2/);
  assert.match((await one('harvard-cite-them-right', sw)).text, /^pandas \(2026\) pandas \(Version 3\.1\.2\) \[Computer program\]\. Available at:/);
  assert.match((await one('chicago-author-date', sw)).text, /^pandas\. 2026\. pandas\. Version 3\.1\.2\. GitHub\. https/);

  const mw = { type: 'entry-dictionary', title: 'Resilience', 'container-title': 'Merriam-Webster.com dictionary', publisher: 'Merriam-Webster', URL: 'https://www.merriam-webster.com/dictionary/resilience', accessed: d(2026, 12, 1) };
  const mla = await one('modern-language-association', mw);
  assert.match(mla.text, /Merriam-Webster\.com Dictionary/);
  const ch = await one('chicago-author-date', mw);
  assert.match(ch.text, /^Merriam-Webster\. n\.d\. “Resilience\.” Merriam-Webster\.com Dictionary\./);
  assert.equal(plain(ch.intext.paren), '(Merriam-Webster, n.d.)');
  assert.match((await one('australian-guide-to-legal-citation', mw)).text, /^Merriam-Webster\.com Dictionary \(online at 1 December 2026\) ‘Resilience’/);
});

test('AGLC: artworks and datasets online are internet materials; articles link by DOI; Acts in one italic run', async () => {
  const art = await one('australian-guide-to-legal-citation', { type: 'graphic', title: 'The starry night', author: [{ given: 'Vincent', family: 'Gogh', 'non-dropping-particle': 'van' }], issued: d(1889), genre: 'Painting', medium: 'Oil on canvas', archive: 'Museum of Modern Art', URL: 'https://www.moma.org/collection/works/79802' });
  assert.match(art.text, /‘The Starry Night’, Museum of Modern Art \(Painting, 1889\) <https/);
  const wb = await one('australian-guide-to-legal-citation', { type: 'dataset', title: 'Population, total', author: [{ literal: 'World Bank' }], 'container-title': 'World Development Indicators', URL: 'https://data.worldbank.org/indicator/SP.POP.TOTL' });
  assert.match(wb.text, /World Development Indicators \(Web Page\) <https/);
  const art2 = await one('australian-guide-to-legal-citation', { type: 'article-journal', title: 'Clinical characteristics', author: [{ family: 'Guan', given: 'Wei-jie' }], 'container-title': 'New England Journal of Medicine', volume: '382', issue: '18', page: '1708-1720', issued: d(2020), DOI: '10.1056/NEJMoa2002032', URL: 'https://pubmed.ncbi.nlm.nih.gov/32109013/' });
  assert.match(art2.text, /<https:\/\/doi\.org\/10\.1056\/NEJMoa2002032>$/);
  const act = await one('australian-guide-to-legal-citation', { type: 'legislation', title: 'Corporations Act', issued: d(2001), 'container-title': 'Cth' });
  assert.equal(act.html, '<div class="csl-entry"><i>Corporations Act 2001</i> (Cth)</div>');
});

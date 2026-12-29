import type { Db } from '../src/lib/db/create-db';
import { breaksFixedNames, offListStrings } from '../src/lib/wiki/fixed-names';
import {
  applyMemory,
  captionsOf,
  createPacer,
  createSilence,
  extractStrings,
  isPublishable,
  pruneFailures,
  translateArticle,
  type TranslationMemory,
} from '../src/lib/wiki/translate';
import { listMemories, loadTranslationJob, releaseLease, saveTranslationWork } from '../src/lib/wiki/translate-store';
import { afterArticle, leaseForScript, type StopReason, type Streaks } from './translate-cli';
import { NO_ANSWER_WAIT_MS, STOPPED, type QueueRun } from './translate-queue';

/**
 * `pnpm translate:es --fix-names`: asks again for the stored translations
 * that call a biome or a crafting station something other than its fixed name
 * (fixed-names.ts), most of them made before requests carried the list.
 *
 * The old translation stands until a better one arrives. A string no provider
 * answers, or that comes back without the fixed name again, keeps the text
 * readers already have, and nothing is counted against it.
 */

export type NamesRun = Pick<
  QueueRun,
  'lang' | 'limit' | 'batchSize' | 'rpm' | 'tpm' | 'concurrency' | 'slugs' | 'dryRun' | 'translate' | 'log'
>;

export type NamesResult = {
  articles: number;
  /** Strings that now use the fixed names. */
  strings: number;
  /** Strings asked for that keep their old translation. */
  kept: number;
  tokens: number;
  stopped: { slug: string; reason: StopReason } | null;
};

export async function fixNames(db: Db, run: NamesRun): Promise<NamesResult> {
  const log = run.log ?? ((line: string) => console.log(line));
  const wanted = run.slugs && new Set(run.slugs);
  const found = (await listMemories(db, run.lang))
    .filter(({ slug }) => !wanted || wanted.has(slug))
    .map(({ slug, memory }) => ({ slug, strings: offListStrings(memory) }))
    .filter(({ strings }) => strings.size > 0);
  const total = found.reduce((n, { strings }) => n + strings.size, 0);
  log(
    `${total} cadenas en ${found.length} artículos no usan el nombre fijo de un bioma o una estación.` +
      (run.dryRun ? ' Simulación: no se llama a ningún modelo ni se escribe nada.' : ''),
  );

  const pacer = createPacer(run.rpm > 0 ? 60_000 / run.rpm : 0, run.translate?.now, run.translate?.sleep, run.tpm);
  const silence = createSilence();
  let streaks: Streaks = { idle: 0, down: 0 };
  const result: NamesResult = { articles: 0, strings: 0, kept: 0, tokens: 0, stopped: null };

  for (const { slug, strings } of found.slice(0, run.limit)) {
    if (run.dryRun) {
      result.articles += 1;
      result.strings += strings.size;
      log(`  ${slug.padEnd(34)} ${strings.size} cadenas`);
      continue;
    }

    const job = await loadTranslationJob(db, slug, run.lang);
    if (!job) continue;
    const lease = await leaseForScript(db, job, run.lang);
    if (lease.kind !== 'acquired') {
      log(`  ${slug.padEnd(34)} omitido: ${lease.kind === 'held' ? 'el sitio lo está traduciendo' : 'no se puede guardar'}`);
      continue;
    }

    try {
      // As of taking the lease: the site may have changed it.
      const old = lease.memory;
      const offList = offListStrings(old);
      const extraction = extractStrings(job.doc, job.title);
      const outcome = await translateArticle({
        doc: job.doc,
        title: job.title,
        lang: run.lang,
        memory: new Map([...old].filter(([english]) => !offList.has(english))),
        // What the article still lacks is the queue's work, not this run's.
        skip: new Set(extraction.strings.filter((s) => !old.has(s))),
        batchSize: run.batchSize,
        concurrency: run.concurrency,
        pacer,
        silence,
        noAnswerWaitMs: NO_ANSWER_WAIT_MS,
        ...run.translate,
      });
      result.tokens += outcome.tokens;

      const memory: TranslationMemory = new Map(old);
      let fixed = 0;
      for (const english of outcome.attempted) {
        const translation = outcome.memory.get(english);
        if (translation === undefined || breaksFixedNames(english, translation)) continue;
        memory.set(english, translation);
        fixed += 1;
      }
      const kept = outcome.attempted.length - fixed;
      result.kept += kept;

      if (fixed > 0) {
        const applied = applyMemory(job.doc, job.title, memory);
        const saved = await saveTranslationWork(db, {
          pageKey: job.pageKey,
          lang: run.lang,
          lease: lease.holder,
          release: true,
          memory: applied.memory,
          failures: pruneFailures(lease.failures, extraction, applied.memory),
          pending: applied.pending,
          publish: isPublishable(applied.total, applied.pending)
            ? {
                title: applied.title,
                doc: applied.doc,
                model: outcome.model ?? job.published?.model ?? 'none',
                version: job.version,
                captions: captionsOf(applied.doc, job.doc),
              }
            : null,
        });
        if (saved.memory === 'stored') {
          result.articles += 1;
          result.strings += fixed;
        }
      }
      log(`  ${slug.padEnd(34)} ${fixed} corregidas${kept > 0 ? `, ${kept} quedan como estaban` : ''}`);

      const next = afterArticle(streaks, { ...outcome, freshSent: outcome.attempted.length });
      streaks = next.streaks;
      if (next.stop) {
        result.stopped = { slug, reason: next.stop };
        break;
      }
    } finally {
      // A no-op when the save already gave it back.
      await releaseLease(db, { pageKey: job.pageKey, lang: run.lang, holder: lease.holder });
    }
  }

  log(
    run.dryRun
      ? `\n${result.strings} cadenas en ${result.articles} artículos.`
      : `\n${result.strings} cadenas corregidas en ${result.articles} artículos; ${result.kept} quedan como estaban ` +
          `(${result.tokens} tokens).`,
  );
  if (result.stopped) log(STOPPED[result.stopped.reason](result.stopped.slug));
  return result;
}

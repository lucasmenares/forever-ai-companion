// English by default, Spanish for Spanish-speaking players, German for German-speaking ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { messagesFor, normalizeLang, runInLang, t } from '../src/i18n.js';

test('languages: Spanish locales map to es, German to de, everything else to English', () => {
  for (const l of ['es', 'es-CL', 'es_MX', 'esES', 'ES-AR']) assert.equal(normalizeLang(l), 'es', l);
  for (const l of ['de', 'de-DE', 'de_DE', 'deDE', 'DE-AT']) assert.equal(normalizeLang(l), 'de', l);
  for (const l of ['en', 'en-US', 'enGB']) assert.equal(normalizeLang(l), 'en', l);
  for (const l of ['fr-FR', 'itIT', '', null]) assert.equal(normalizeLang(l), null, String(l));
});

test('every message exists in English, Spanish and German, with the same placeholders', () => {
  const en = messagesFor('en');
  const vars = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
  for (const [lang, name] of [['es', 'Spanish'], ['de', 'German']]) {
    const msgs = messagesFor(lang);
    for (const key of Object.keys(en)) {
      assert.ok(msgs[key], `missing ${name}: ${key}`);
      assert.equal(vars(msgs[key]), vars(en[key]), `placeholders differ (${lang}): ${key}`);
    }
  }
  assert.equal(runInLang('en', () => t('tooSlow', { bin: 'codex' })), 'codex took too long to answer.');
  assert.equal(runInLang('es', () => t('tooSlow', { bin: 'codex' })), 'codex tardó demasiado en responder.');
  assert.equal(runInLang('de-DE', () => t('tooSlow', { bin: 'codex' })), 'codex hat zu lange für die Antwort gebraucht.');
  assert.equal(runInLang('fr', () => t('noSuchKey')), 'noSuchKey', 'unknown keys never crash');
});

test('tray and close dialog texts resolve in the active app language', () => {
  assert.equal(runInLang('en', () => t('trayKeep')), 'Keep running in the background');
  assert.match(runInLang('en', () => t('trayAskText')), /\n\n/, 'line breaks arrive as real newlines');
  assert.equal(runInLang('es', () => t('trayQuit')), 'Cerrar la app');
  assert.equal(runInLang('de', () => t('trayQuit')), 'App schließen');
});

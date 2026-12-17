import assert from 'node:assert/strict';
import test from 'node:test';

import { barState, parseLine, type CommandHandler } from '../src/lib/commands';
import {
  EXPORT_PARTS,
  EXPORT_PARTS_STORAGE_KEY,
  EXPORT_PART_LIST,
  buildExportSubmenuItems,
  defaultExportParts,
  exportIncludeForRequest,
  exportMenuScrollDelta,
  formatExportMessage,
  formatLeftOut,
  isEverythingSelected,
  isTablesOnlySelected,
  leftOutOfRun,
  leftOutParts,
  loadExportParts,
  runHasReadableText,
  saveExportParts,
  tablesOnlyExportParts,
} from '../src/lib/exportChoice';

function memoryStorage(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    dump: () => Object.fromEntries(store.entries()),
  };
}

test('defaults, presets and include payload rules', () => {
  const all = defaultExportParts();
  assert.equal(isEverythingSelected(all), true);
  assert.equal(isTablesOnlySelected(all), false);
  assert.equal(exportIncludeForRequest(all), undefined);
  assert.deepEqual(leftOutParts(all), []);
  assert.equal(formatLeftOut(all), '');

  const tables = tablesOnlyExportParts();
  assert.equal(isEverythingSelected(tables), false);
  assert.equal(isTablesOnlySelected(tables), true);
  assert.deepEqual(exportIncludeForRequest(tables), ['codebook', 'pathway']);
  assert.deepEqual(leftOutParts(tables), ['images', 'text', 'json']);
  assert.equal(formatLeftOut(tables), 'without screenshots, text and json');

  const none = { codebook: false, pathway: false, images: false, text: false, json: false };
  assert.deepEqual(exportIncludeForRequest(none), []);
  assert.deepEqual(leftOutParts(none), [...EXPORT_PARTS]);
});

test('leftOutOfRun names only what the run could have had', () => {
  const bare = { hasDimensions: false, hasText: false };
  const full = { hasDimensions: true, hasText: true };
  assert.equal(leftOutOfRun(defaultExportParts(), full), '');
  assert.equal(leftOutOfRun(tablesOnlyExportParts(), full), 'without screenshots, text and json');
  assert.equal(leftOutOfRun(tablesOnlyExportParts(), bare), 'without screenshots and json');
  const noCodebookOrText = { ...defaultExportParts(), codebook: false, text: false };
  assert.equal(leftOutOfRun(noCodebookOrText, full), 'without codebook and text');
  assert.equal(leftOutOfRun(noCodebookOrText, bare), '');
});

test('formatExportMessage reports left-out parts in plain British English', () => {
  assert.equal(
    formatExportMessage('exported accepted steps', defaultExportParts()),
    'exported accepted steps',
  );
  assert.equal(
    formatExportMessage('exported accepted steps', { ...defaultExportParts(), images: false }),
    'exported accepted steps, without screenshots',
  );
  assert.equal(
    formatExportMessage('exported accepted steps', { ...defaultExportParts(), images: false, text: false }),
    'exported accepted steps, without screenshots and text',
  );
  assert.equal(
    formatExportMessage('exported 2 tasks', tablesOnlyExportParts()),
    'exported 2 tasks, without screenshots, text and json',
  );
});

test('loadExportParts and saveExportParts persist cleanly and tolerate odd storage', () => {
  const storage = memoryStorage();
  assert.deepEqual(loadExportParts(storage), defaultExportParts());

  const chosen = { codebook: true, pathway: false, images: false, text: true, json: false };
  saveExportParts(chosen, storage);
  assert.deepEqual(loadExportParts(storage), chosen);
  assert.ok(EXPORT_PARTS_STORAGE_KEY in storage.dump());

  // Odd values in storage never throw and fall back per missing/invalid field.
  for (const weird of ['{not json', 'null', '[]', '"text"', '42']) {
    assert.deepEqual(loadExportParts(memoryStorage({ [EXPORT_PARTS_STORAGE_KEY]: weird })), defaultExportParts());
  }
  const partial = memoryStorage({
    [EXPORT_PARTS_STORAGE_KEY]: JSON.stringify({ images: false, text: 'yes', extra: false }),
  });
  assert.deepEqual(loadExportParts(partial), {
    codebook: true,
    pathway: true,
    images: false,
    text: true,
    json: true,
  });

  // Throwing storage (private mode / blocked storage) is tolerated.
  const broken = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
  };
  assert.deepEqual(loadExportParts(broken), defaultExportParts());
  assert.doesNotThrow(() => saveExportParts(chosen, broken));
});

test('runHasReadableText reflects read, earlier and waiting text', () => {
  assert.equal(runHasReadableText(null), false);
  assert.equal(runHasReadableText({ waiting: 0, read: 0, failed: 3, earlier: 0 }), false);
  assert.equal(runHasReadableText({ waiting: 2, read: 0, failed: 0, earlier: 0 }), true);
  assert.equal(runHasReadableText({ waiting: 0, read: 1, failed: 0, earlier: 0 }), true);
  assert.equal(runHasReadableText({ waiting: 0, read: 0, failed: 0, earlier: 4 }), true);
});

test('exportMenuScrollDelta brings the whole open menu into view while keeping the trigger below the top bar', () => {
  // Already in view: no scroll.
  assert.equal(exportMenuScrollDelta({ top: 120, bottom: 150 }, { top: 160, bottom: 600 }, 900, 48, 12), 0);

  // Workspace mode at 1360x900: menu overflows bottom (655..1101) -> scroll down just enough for 12px room.
  assert.equal(exportMenuScrollDelta({ top: 615, bottom: 645 }, { top: 655, bottom: 1101 }, 900, 48, 12), 213);

  // Pathway at 1024x640: menu runs 241..687 -> scroll down 59px so bottom lands at 628.
  assert.equal(exportMenuScrollDelta({ top: 201, bottom: 231 }, { top: 241, bottom: 687 }, 640, 48, 12), 59);

  // Short 600px window where menu fills available height: clamped so trigger stays below topInset (48).
  assert.equal(exportMenuScrollDelta({ top: 200, bottom: 230 }, { top: 240, bottom: 740 }, 600, 48, 12), 152);

  // Trigger scrolled above fixed top bar: scroll up so trigger sits at topInset.
  assert.equal(exportMenuScrollDelta({ top: -120, bottom: -90 }, { top: -80, bottom: 366 }, 900, 48, 12), -168);
});

test('buildExportSubmenuItems builds both tasks panel and menu bar submenus from one function', () => {
  const calls: string[] = [];
  const taskMenu = buildExportSubmenuItems({
    canExportAccepted: false,
    canExportAll: true,
    exportPending: false,
    hasDimensions: false,
    onExportRun: (mode) => calls.push(`run:${mode}`),
    onDownloadCodebook: () => calls.push('codebook'),
    onDownloadPathwayTables: () => calls.push('tables'),
    onChooseExport: () => calls.push('choose'),
  });

  assert.deepEqual(
    taskMenu.map((item) => [item.label, Boolean(item.divider), Boolean(item.disabled), item.hint]),
    [
      ['accepted steps', false, true, 'none'],
      ['all steps', false, false, undefined],
      ['codebook', true, true, 'none'],
      ['pathway tables', false, true, 'none'],
      ['choose…', true, false, undefined],
    ],
  );
  taskMenu[1].run?.();
  taskMenu[4].run?.();
  assert.deepEqual(calls, ['run:all', 'choose']);

  calls.length = 0;
  const barMenu = buildExportSubmenuItems({
    canExportAccepted: true,
    canExportAll: true,
    exportPending: false,
    hasDimensions: true,
    onExportRun: (mode) => calls.push(`run:${mode}`),
    onDownloadCodebook: () => calls.push('codebook'),
    onDownloadPathwayTables: () => calls.push('tables'),
    onChooseExport: () => calls.push('choose'),
    canDownloadPathwayFigure: true,
    onDownloadPathwayFigure: (fmt) => calls.push(`figure:${fmt}`),
  });

  assert.deepEqual(
    barMenu.map((item) => [item.label, Boolean(item.divider), Boolean(item.disabled)]),
    [
      ['accepted steps', false, false],
      ['all steps', false, false],
      ['codebook', true, false],
      ['pathway tables', false, false],
      ['pathway figure (png)', false, false],
      ['pathway figure (svg)', false, false],
      ['choose…', true, false],
    ],
  );
  barMenu[0].run?.();
  barMenu[2].run?.();
  barMenu[3].run?.();
  barMenu[4].run?.();
  barMenu[5].run?.();
  assert.deepEqual(calls, ['run:accepted', 'codebook', 'tables', 'figure:png', 'figure:svg']);
});

test('export commands parse steps, codebook and pathway csv/svg/png forms', () => {
  assert.equal(parseLine('/export steps accepted').spec?.id, 'export');
  assert.equal(parseLine('/export steps accepted').arg, 'accepted');
  assert.equal(parseLine('/export steps all').arg, 'all');
  assert.equal(parseLine('/export steps choose').spec?.id, 'export');
  assert.equal(parseLine('/export steps choose').arg, 'choose');
  assert.equal(parseLine('/export accepted').spec?.id, 'export');
  assert.equal(parseLine('/export accepted').arg, 'accepted');
  assert.equal(parseLine('/export choose').spec?.id, 'export');
  assert.equal(parseLine('/export choose').arg, 'choose');
  assert.equal(parseLine('/w').spec?.id, 'export');

  assert.equal(parseLine('/export codebook').spec?.id, 'exportcodebook');
  assert.equal(parseLine('/export coding scheme').spec?.id, 'exportcodebook');

  assert.equal(parseLine('/export pathway png').spec?.id, 'download');
  assert.equal(parseLine('/export pathway png').arg, 'png');
  assert.equal(parseLine('/export pathway svg').arg, 'svg');
  assert.equal(parseLine('/export pathway csv').spec?.id, 'download');
  assert.equal(parseLine('/export pathway csv').arg, 'csv');
  assert.equal(parseLine('/export svg').spec?.id, 'download');
  assert.equal(parseLine('/export svg').arg, 'svg');
  assert.equal(parseLine('/export csv').spec?.id, 'download');
  assert.equal(parseLine('/export csv').arg, 'csv');

  const run = () => undefined;
  const stepsLookup = (key: string): CommandHandler | undefined =>
    ({
      export: { run },
      exportcodebook: { run },
      download: {
        choices: () => [
          { value: 'csv', note: 'screens, moves and phases' },
          { value: 'png', note: 'open the pathway first', suggest: false },
          { value: 'svg', note: 'open the pathway first', suggest: false },
        ],
        check: (value: string) => (value === 'csv' ? null : 'open the pathway to export its figure'),
        run,
      },
    })[key];

  assert.equal(barState('/export codebook', stepsLookup).ready, true);
  assert.equal(barState('/export csv', stepsLookup).ready, true);
  assert.equal(barState('/export svg', stepsLookup).ready, false);
  assert.equal(barState('/export svg', stepsLookup).problem, 'open the pathway to export its figure');
  assert.equal(barState('/export steps choose', stepsLookup).ready, true);
});

test('every part says which kinds of file it puts in the zip', () => {
  assert.deepEqual(EXPORT_PART_LIST.map((item) => item.part), [...EXPORT_PARTS]);
  for (const { fileTypes } of EXPORT_PART_LIST) assert.match(fileTypes, /^\.[a-z]+( \.[a-z]+)*$/);
});

import React, { useEffect, useMemo, useState } from 'react';
import { observer } from 'mobx-react-lite';

import { Icon } from '../Icon';
import { useTemplateStore } from '../../stores/templateStore';
import { useStyleCardsStore } from '../../stores/styleCardsStore';
import {
  buildTransferFile,
  buildRecommendedExportSelection,
  chooseAndPreviewTransferImport,
  countTerminologyEntries,
  exportTransferFile,
  getTestMeasureId,
  importTransferSelection,
  loadTransferInventory,
  normalizeTransferSelection,
  type LocalScribeTransferTemplateStylePairing,
  type LocalScribeTransferTestMeasure,
  type LocalScribeTransferWritingStyle,
  type TransferImportPreview,
  type TransferImportSummary,
  type TransferInventory,
  type TransferSelection,
} from '../../services/localScribeTransferService';
import type { TemplateSpec } from '../../stores/templateStore';

function plural(count: number, singular: string, pluralLabel = `${singular}s`): string {
  if (singular === 'selected') {
    return `${count} selected`;
  }
  return `${count} ${count === 1 ? singular : pluralLabel}`;
}

function selectedCountLabel(count: number): string {
  return `${count} selected`;
}

function transferTotal(counts: {
  templates: number;
  terminologyEntries: number;
  testMeasures: number;
  writingStyles: number;
  templateStylePairings: number;
}): number {
  return counts.templates
    + counts.terminologyEntries
    + counts.testMeasures
    + counts.writingStyles
    + counts.templateStylePairings;
}

function pairingLabel(pairing: LocalScribeTransferTemplateStylePairing): string {
  return `${pairing.templateName} -> ${pairing.writingStyleName}`;
}

function makeExportSelection(inventory: TransferInventory, selected: boolean): TransferSelection {
  return {
    templateKeys: selected ? inventory.templates.map(template => template.key) : [],
    terminologyCategoryNames: selected ? inventory.terminologyCategories.map(category => category.name) : [],
    testMeasureIds: selected ? inventory.testMeasures.map(getTestMeasureId) : [],
    writingStyleIds: selected ? inventory.writingStyles.map(style => style.id) : [],
    templateStylePairingIds: selected ? inventory.templateStylePairings.map(pairing => pairing.id) : [],
  };
}

function countSelectedExportItems(inventory: TransferInventory, selection: TransferSelection) {
  const safeSelection = normalizeTransferSelection(selection);
  const selectedTemplateKeys = new Set(safeSelection.templateKeys);
  const selectedCategories = new Set(safeSelection.terminologyCategoryNames);
  const selectedTerminologyEntryIds = new Set(safeSelection.terminologyEntryIds);
  const selectedMeasures = new Set(safeSelection.testMeasureIds);
  const selectedWritingStyleIds = new Set(safeSelection.writingStyleIds);
  const selectedPairingIds = new Set(safeSelection.templateStylePairingIds);
  return {
    templates: inventory.templates.filter(template => selectedTemplateKeys.has(template.key)).length,
    terminologyEntries: inventory.terminologyCategories
      .reduce((sum, category) => sum + category.entries.filter((entry) => {
        const categorySelected = selectedCategories.has(category.name);
        const entrySelected = selectedTerminologyEntryIds.size === 0 || selectedTerminologyEntryIds.has(entry.id);
        return categorySelected && entrySelected;
      }).length, 0),
    testMeasures: inventory.testMeasures.filter(measure => selectedMeasures.has(getTestMeasureId(measure))).length,
    writingStyles: inventory.writingStyles.filter(style => selectedWritingStyleIds.has(style.id)).length,
    templateStylePairings: inventory.templateStylePairings.filter(pairing => selectedPairingIds.has(pairing.id)).length,
  };
}

function countSelectedImportItems(preview: TransferImportPreview | null, selection: TransferSelection) {
  if (!preview) return { templates: 0, terminologyEntries: 0, testMeasures: 0, writingStyles: 0, templateStylePairings: 0 };
  const safeSelection = normalizeTransferSelection(selection);
  const selectedTemplateKeys = new Set(safeSelection.templateKeys);
  const selectedTermIds = new Set(safeSelection.terminologyEntryIds);
  const selectedMeasures = new Set(safeSelection.testMeasureIds);
  const selectedWritingStyleIds = new Set(safeSelection.writingStyleIds);
  const selectedPairingIds = new Set(safeSelection.templateStylePairingIds);
  return {
    templates: preview.inventory.templates.filter(template => selectedTemplateKeys.has(template.key)).length,
    terminologyEntries: preview.inventory.terminologyCategories
      .flatMap(category => category.entries)
      .filter(entry => selectedTermIds.has(entry.id)).length,
    testMeasures: preview.inventory.testMeasures.filter(measure => selectedMeasures.has(getTestMeasureId(measure))).length,
    writingStyles: preview.inventory.writingStyles.filter(style => selectedWritingStyleIds.has(style.id)).length,
    templateStylePairings: preview.inventory.templateStylePairings.filter(pairing => selectedPairingIds.has(pairing.id)).length,
  };
}

function withImportablePairingsOnly(
  selection: TransferSelection,
  importablePairingIds: Set<string>
): TransferSelection {
  const safeSelection = normalizeTransferSelection(selection);
  return {
    ...safeSelection,
    templateStylePairingIds: safeSelection.templateStylePairingIds.filter((id) => importablePairingIds.has(id)),
  };
}

function ToggleRow({
  checked,
  disabled,
  label,
  detail,
  badge,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  detail?: string;
  badge?: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className={`transfer-check-row ${disabled ? 'is-disabled' : ''}`}>
      {disabled ? (
        <span className="transfer-check-indicator transfer-check-indicator-disabled" aria-hidden="true">
          -
        </span>
      ) : (
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
      )}
      <span className="transfer-check-copy">
        <span className="transfer-check-title">
          {label}
          {badge ? <span className="transfer-badge">{badge}</span> : null}
        </span>
        {detail ? <span className="transfer-check-detail">{detail}</span> : null}
      </span>
    </label>
  );
}

function StatCard({
  icon,
  value,
  label,
}: {
  icon: string;
  value: string;
  label: string;
}) {
  return (
    <div className="transfer-stat-card">
      <div className="transfer-stat-icon">
        <Icon name={icon} size={18} aria-hidden />
      </div>
      <div className="transfer-stat-copy">
        <strong>{value}</strong>
        <span>{label}</span>
      </div>
    </div>
  );
}

export const TemplateLibraryTransferPane: React.FC = observer(() => {
  const templateStore = useTemplateStore();
  const styleCardsStore = useStyleCardsStore();
  const [workflow, setWorkflow] = useState<'home' | 'export' | 'import'>('home');
  const [expandedExportMeasureCategories, setExpandedExportMeasureCategories] = useState<string[]>([]);
  const [expandedExportTemplateCategories, setExpandedExportTemplateCategories] = useState<string[]>([]);
  const [expandedImportTemplateCategories, setExpandedImportTemplateCategories] = useState<string[]>([]);
  const [expandedImportMeasureCategories, setExpandedImportMeasureCategories] = useState<string[]>([]);
  const [expandedImportTerminologyCategories, setExpandedImportTerminologyCategories] = useState<string[]>([]);
  const [inventory, setInventory] = useState<TransferInventory | null>(null);
  const [exportSelection, setExportSelection] = useState<TransferSelection>({
    templateKeys: [],
    terminologyCategoryNames: [],
    terminologyEntryIds: [],
    testMeasureIds: [],
    writingStyleIds: [],
    templateStylePairingIds: [],
  });
  const [importPreview, setImportPreview] = useState<TransferImportPreview | null>(null);
  const [importSelection, setImportSelection] = useState<TransferSelection>({
    templateKeys: [],
    terminologyCategoryNames: [],
    terminologyEntryIds: [],
    testMeasureIds: [],
    writingStyleIds: [],
    templateStylePairingIds: [],
  });
  const [status, setStatus] = useState<{ kind: 'success' | 'error' | 'info'; message: string; details?: string[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [importSummary, setImportSummary] = useState<TransferImportSummary | null>(null);

  const refreshInventory = async () => {
    setLoading(true);
    setStatus(null);
    try {
      const next = await loadTransferInventory(templateStore.templates, styleCardsStore.styleCards);
      setInventory(next);
      setExportSelection(buildRecommendedExportSelection(next, templateStore.templates, styleCardsStore.styleCards));
    } catch (error: any) {
      setStatus({ kind: 'error', message: error?.message || 'Unable to load templates, libraries, and writing styles.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refreshInventory();
  }, []);

  const exportCounts = useMemo(() => {
    if (!inventory) return { templates: 0, terminologyEntries: 0, testMeasures: 0, writingStyles: 0, templateStylePairings: 0 };
    return countSelectedExportItems(inventory, exportSelection);
  }, [inventory, exportSelection]);

  const importCounts = useMemo(() => countSelectedImportItems(importPreview, importSelection), [importPreview, importSelection]);

  const exportDisabled = !inventory
    || loading
    || transferTotal(exportCounts) === 0;

  const handleExport = async () => {
    if (!inventory) return;
    setLoading(true);
    setStatus(null);
    try {
      const pack = buildTransferFile(inventory, exportSelection);
      const path = await exportTransferFile(pack);
      if (!path) {
        setStatus({ kind: 'info', message: 'Export canceled.' });
        return;
      }
      setStatus({
        kind: 'success',
        message: 'Template & Library Transfer exported.',
        details: [
          `${plural(exportCounts.templates, 'template')}, ${plural(exportCounts.terminologyEntries, 'terminology entry', 'terminology entries')}, ${plural(exportCounts.testMeasures, 'test measure')}, ${plural(exportCounts.writingStyles, 'writing style')}, and ${plural(exportCounts.templateStylePairings, 'pairing')} saved.`,
          'You can move this LocalScribe transfer file to another computer and import it there.',
        ],
      });
    } catch (error: any) {
      setStatus({ kind: 'error', message: error?.message || 'Export failed.' });
    } finally {
      setLoading(false);
    }
  };

  const handleChooseImport = async () => {
    setLoading(true);
    setStatus(null);
    setImportSummary(null);
    try {
      const preview = await chooseAndPreviewTransferImport(templateStore.templates, styleCardsStore.styleCards);
      if (!preview) {
        setStatus({ kind: 'info', message: 'Import canceled.' });
        return;
      }
      setImportPreview(preview);
      setImportSelection(preview.recommendedSelection);
      setWorkflow('import');
      const totalCounts = preview.counts;
      const dupCounts = preview.duplicates;
      const hasAnyNonDuplicates = totalCounts.templates > dupCounts.duplicateTemplateKeys.length
        || totalCounts.terminologyEntries > dupCounts.duplicateTerminologyEntryIds.length
        || totalCounts.testMeasures > dupCounts.duplicateTestMeasureIds.length
        || totalCounts.writingStyles > dupCounts.duplicateWritingStyleIds.length
        || totalCounts.templateStylePairings > dupCounts.duplicateTemplateStylePairingIds.length;
      setStatus({
        kind: 'info',
        message: hasAnyNonDuplicates
          ? 'Review this transfer before importing. Duplicate items are shown but unavailable.'
          : 'All items in this file already exist in LocalScribe. Import is disabled.',
      });
    } catch (error: any) {
      setStatus({ kind: 'error', message: error?.message || 'Unable to open transfer file.' });
    } finally {
      setLoading(false);
    }
  };

  const handleImport = async () => {
    if (!importPreview) return;
    setLoading(true);
    setStatus(null);
    try {
      const summary = await importTransferSelection(
        importPreview,
        effectiveImportSelection,
        templateStore.templates,
        styleCardsStore.styleCards,
        (template) => templateStore.addCustomTemplate(template),
        () => templateStore.flushPersistenceQueue(),
        (style) => styleCardsStore.addImportedStyleCard(style),
        (templateKey, styleId) => templateStore.setTemplatePairedWritingStyle(templateKey, styleId),
        () => templateStore.flushPersistenceQueue()
      );
      setImportSummary(summary);
      const importedTotal = transferTotal(summary.imported);
      setImportPreview(null);
      setWorkflow('home');
      await refreshInventory();
      setStatus({
        kind: importedTotal > 0 ? 'success' : 'info',
        message: importedTotal > 0
          ? 'Import complete. Items were copied into LocalScribe.'
          : 'Import complete. No new items were copied.',
        details: [
          `Imported ${plural(summary.imported.templates, 'template')}, ${plural(summary.imported.terminologyEntries, 'terminology entry', 'terminology entries')}, ${plural(summary.imported.testMeasures, 'test measure')}, ${plural(summary.imported.writingStyles, 'writing style')}, and ${plural(summary.imported.templateStylePairings, 'pairing')}.`,
          `Skipped ${plural(summary.skipped.duplicateTemplates, 'duplicate template')}, ${plural(summary.skipped.duplicateTerminologyEntries, 'duplicate terminology entry', 'duplicate terminology entries')}, ${plural(summary.skipped.duplicateTestMeasures, 'duplicate test measure')}, ${plural(summary.skipped.duplicateWritingStyles, 'duplicate writing style')}, and ${plural(summary.skipped.duplicateTemplateStylePairings, 'duplicate pairing')}.`,
          summary.skipped.unresolvedTemplateStylePairings > 0
            ? `Skipped ${plural(summary.skipped.unresolvedTemplateStylePairings, 'unavailable pairing')} because the matching template or writing style was not importable.`
            : '',
          summary.skipped.alreadyPairedTemplateStylePairings > 0
            ? `Skipped ${plural(summary.skipped.alreadyPairedTemplateStylePairings, 'pairing')} because the template already had a paired writing style.`
            : '',
          importedTotal === 0
            ? 'This usually means the selected items already exist, were unavailable, or nothing importable was selected.'
            : '',
        ].filter(Boolean),
      });
    } catch (error: any) {
      setStatus({ kind: 'error', message: error?.message || 'Import failed.' });
    } finally {
      setLoading(false);
    }
  };

  const toggleExportTemplate = (key: string, checked: boolean) => {
    setExportSelection(prev => ({
      ...prev,
      templateKeys: checked
        ? Array.from(new Set([...prev.templateKeys, key]))
        : prev.templateKeys.filter(item => item !== key),
      templateStylePairingIds: checked
        ? prev.templateStylePairingIds
        : prev.templateStylePairingIds.filter((pairingId) => {
            const pairing = inventory?.templateStylePairings.find((item) => item.id === pairingId);
            return pairing?.templateKey !== key;
          }),
    }));
  };

  const toggleExportCategory = (name: string, checked: boolean) => {
    const category = inventory?.terminologyCategories.find((item) => item.name === name);
    const entryIds = category?.entries.map((entry) => entry.id) || [];
    setExportSelection(prev => ({
      ...prev,
      terminologyCategoryNames: checked
        ? Array.from(new Set([...prev.terminologyCategoryNames, name]))
        : prev.terminologyCategoryNames.filter(item => item !== name),
      terminologyEntryIds: checked
        ? Array.from(new Set([...(prev.terminologyEntryIds || []), ...entryIds]))
        : (prev.terminologyEntryIds || []).filter((item) => !entryIds.includes(item)),
    }));
  };

  const toggleExportMeasure = (id: string, checked: boolean) => {
    setExportSelection(prev => ({
      ...prev,
      testMeasureIds: checked
        ? Array.from(new Set([...prev.testMeasureIds, id]))
        : prev.testMeasureIds.filter(item => item !== id),
    }));
  };

  const toggleExportWritingStyle = (id: string, checked: boolean) => {
    setExportSelection(prev => ({
      ...prev,
      writingStyleIds: checked
        ? Array.from(new Set([...prev.writingStyleIds, id]))
        : prev.writingStyleIds.filter(item => item !== id),
      templateStylePairingIds: checked
        ? prev.templateStylePairingIds
        : prev.templateStylePairingIds.filter((pairingId) => {
            const pairing = inventory?.templateStylePairings.find((item) => item.id === pairingId);
            return pairing?.writingStyleId !== id;
          }),
    }));
  };

  const toggleExportTemplateStylePairing = (id: string, checked: boolean) => {
    setExportSelection(prev => ({
      ...prev,
      templateStylePairingIds: checked
        ? Array.from(new Set([...prev.templateStylePairingIds, id]))
        : prev.templateStylePairingIds.filter(item => item !== id),
    }));
  };

  const toggleImportTemplate = (key: string, checked: boolean) => {
    setImportSelection(prev => ({
      ...prev,
      templateKeys: checked
        ? Array.from(new Set([...prev.templateKeys, key]))
        : prev.templateKeys.filter(item => item !== key),
      templateStylePairingIds: checked
        ? prev.templateStylePairingIds
        : prev.templateStylePairingIds.filter((pairingId) => {
            const pairing = importPreview?.inventory.templateStylePairings.find((item) => item.id === pairingId);
            return pairing?.templateKey !== key;
          }),
    }));
  };

  const toggleImportTerminologyEntry = (id: string, checked: boolean) => {
    setImportSelection(prev => ({
      ...prev,
      terminologyEntryIds: checked
        ? Array.from(new Set([...(prev.terminologyEntryIds || []), id]))
        : (prev.terminologyEntryIds || []).filter(item => item !== id),
    }));
  };

  const toggleImportCategory = (categoryName: string, checked: boolean) => {
    if (!importPreview) return;
    const category = importPreview.inventory.terminologyCategories.find(item => item.name === categoryName);
    const entryIds = category?.entries.map(entry => entry.id) || [];
    setImportSelection(prev => {
      const current = new Set(prev.terminologyEntryIds || []);
      for (const id of entryIds) {
        if (checked) current.add(id);
        else current.delete(id);
      }
      return {
        ...prev,
        terminologyCategoryNames: checked
          ? Array.from(new Set([...prev.terminologyCategoryNames, categoryName]))
          : prev.terminologyCategoryNames.filter(item => item !== categoryName),
        terminologyEntryIds: Array.from(current),
      };
    });
  };

  const toggleImportMeasure = (id: string, checked: boolean) => {
    setImportSelection(prev => ({
      ...prev,
      testMeasureIds: checked
        ? Array.from(new Set([...prev.testMeasureIds, id]))
        : prev.testMeasureIds.filter(item => item !== id),
    }));
  };

  const toggleImportWritingStyle = (id: string, checked: boolean) => {
    setImportSelection(prev => ({
      ...prev,
      writingStyleIds: checked
        ? Array.from(new Set([...prev.writingStyleIds, id]))
        : prev.writingStyleIds.filter(item => item !== id),
      templateStylePairingIds: checked
        ? prev.templateStylePairingIds
        : prev.templateStylePairingIds.filter((pairingId) => {
            const pairing = importPreview?.inventory.templateStylePairings.find((item) => item.id === pairingId);
            return pairing?.writingStyleId !== id;
          }),
    }));
  };

  const toggleImportTemplateStylePairing = (id: string, checked: boolean) => {
    setImportSelection(prev => ({
      ...prev,
      templateStylePairingIds: checked
        ? Array.from(new Set([...prev.templateStylePairingIds, id]))
        : prev.templateStylePairingIds.filter(item => item !== id),
    }));
  };

  const { duplicateTemplates, duplicateTerms, duplicateMeasures, duplicateWritingStyles, duplicatePairings } = useMemo(() => ({
    duplicateTemplates: new Set(importPreview?.duplicates.duplicateTemplateKeys || []),
    duplicateTerms: new Set(importPreview?.duplicates.duplicateTerminologyEntryIds || []),
    duplicateMeasures: new Set(importPreview?.duplicates.duplicateTestMeasureIds || []),
    duplicateWritingStyles: new Set(importPreview?.duplicates.duplicateWritingStyleIds || []),
    duplicatePairings: new Set(importPreview?.duplicates.duplicateTemplateStylePairingIds || []),
  }), [importPreview]);
  const exportMeasuresByCategory = useMemo(() => {
    const groups = new Map<string, LocalScribeTransferTestMeasure[]>();
    for (const measure of inventory?.testMeasures || []) {
      const category = measure.category || 'Other';
      if (!groups.has(category)) groups.set(category, []);
      groups.get(category)!.push(measure);
    }
    return Array.from(groups.entries()).sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()));
  }, [inventory?.testMeasures]);
  const importMeasuresByCategory = useMemo(() => {
    const groups = new Map<string, LocalScribeTransferTestMeasure[]>();
    for (const measure of importPreview?.inventory.testMeasures || []) {
      const category = measure.category || 'Other';
      if (!groups.has(category)) groups.set(category, []);
      groups.get(category)!.push(measure);
    }
    return Array.from(groups.entries()).sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()));
  }, [importPreview]);
  const exportStylesById = useMemo(() => new Map((inventory?.writingStyles || []).map((style) => [style.id, style])), [inventory?.writingStyles]);
  const importStylesById = useMemo(() => new Map((importPreview?.inventory.writingStyles || []).map((style) => [style.id, style])), [importPreview]);

  const canResolveImportPairing = (pairing: LocalScribeTransferTemplateStylePairing) => {
    if (duplicatePairings.has(pairing.id)) return false;
    const templateImported = importSelection.templateKeys.includes(pairing.templateKey);
    const templateDuplicate = duplicateTemplates.has(pairing.templateKey);
    const styleImported = importSelection.writingStyleIds.includes(pairing.writingStyleId);
    const styleMissingFromPack = !importStylesById.has(pairing.writingStyleId);
    const styleDuplicate = duplicateWritingStyles.has(pairing.writingStyleId);
    const styleLikelyPreset = styleMissingFromPack;
    const templateResolvable = templateImported || templateDuplicate;
    const styleResolvable = styleImported || styleDuplicate || styleLikelyPreset;
    return templateResolvable && styleResolvable;
  };
  const importablePairingIds = useMemo(() => new Set(
    (importPreview?.inventory.templateStylePairings || [])
      .filter((pairing) => canResolveImportPairing(pairing))
      .map((pairing) => pairing.id)
  ), [
    importPreview,
    importSelection.templateKeys,
    importSelection.writingStyleIds,
    duplicatePairings,
    duplicateTemplates,
    duplicateWritingStyles,
    importStylesById,
  ]);
  const effectiveImportSelection = useMemo(
    () => withImportablePairingsOnly(importSelection, importablePairingIds),
    [importSelection, importablePairingIds]
  );
  const effectiveImportCounts = useMemo(
    () => countSelectedImportItems(importPreview, effectiveImportSelection),
    [importPreview, effectiveImportSelection]
  );

  const allItemsAreDuplicates = useMemo(() => {
    if (!importPreview) return false;
    const totalCounts = importPreview.counts;
    const dupCounts = importPreview.duplicates;
    const totalItems = totalCounts.templates + totalCounts.terminologyEntries + totalCounts.testMeasures + totalCounts.writingStyles + totalCounts.templateStylePairings;
    const duplicateItems = dupCounts.duplicateTemplateKeys.length + dupCounts.duplicateTerminologyEntryIds.length + dupCounts.duplicateTestMeasureIds.length + dupCounts.duplicateWritingStyleIds.length + dupCounts.duplicateTemplateStylePairingIds.length;
    const allTemplatesDup = totalCounts.templates === 0 || totalCounts.templates === dupCounts.duplicateTemplateKeys.length;
    const allTermsDup = totalCounts.terminologyEntries === 0 || totalCounts.terminologyEntries === dupCounts.duplicateTerminologyEntryIds.length;
    const allMeasuresDup = totalCounts.testMeasures === 0 || totalCounts.testMeasures === dupCounts.duplicateTestMeasureIds.length;
    const allStylesDup = totalCounts.writingStyles === 0 || totalCounts.writingStyles === dupCounts.duplicateWritingStyleIds.length;
    const allPairingsDup = totalCounts.templateStylePairings === 0 || totalCounts.templateStylePairings === dupCounts.duplicateTemplateStylePairingIds.length;
    return totalItems > 0 && allTemplatesDup && allTermsDup && allMeasuresDup && allStylesDup && allPairingsDup;
  }, [importPreview]);

  const hasNonDuplicateItems = useMemo(() => {
    if (!importPreview) return false;
    const totalCounts = importPreview.counts;
    const dupCounts = importPreview.duplicates;
    return totalCounts.templates > dupCounts.duplicateTemplateKeys.length
      || totalCounts.terminologyEntries > dupCounts.duplicateTerminologyEntryIds.length
      || totalCounts.testMeasures > dupCounts.duplicateTestMeasureIds.length
      || totalCounts.writingStyles > dupCounts.duplicateWritingStyleIds.length
      || totalCounts.templateStylePairings > dupCounts.duplicateTemplateStylePairingIds.length;
  }, [importPreview]);

  const toggleExpanded = (category: string, list: string[], setter: (next: string[]) => void) => {
    setter(list.includes(category) ? list.filter(item => item !== category) : [...list, category]);
  };

  const setExportMeasureCategory = (category: string, checked: boolean) => {
    const measures = exportMeasuresByCategory.find(([name]) => name === category)?.[1] || [];
    const ids = measures.map(getTestMeasureId);
    setExportSelection(prev => {
      const current = new Set(prev.testMeasureIds);
      for (const id of ids) {
        if (checked) current.add(id);
        else current.delete(id);
      }
      return { ...prev, testMeasureIds: Array.from(current) };
    });
  };

  const setImportMeasureCategory = (category: string, checked: boolean) => {
    const measures = importMeasuresByCategory.find(([name]) => name === category)?.[1] || [];
    const ids = measures.map(getTestMeasureId).filter(id => !duplicateMeasures.has(id));
    setImportSelection(prev => {
      const current = new Set(prev.testMeasureIds);
      for (const id of ids) {
        if (checked) current.add(id);
        else current.delete(id);
      }
      return { ...prev, testMeasureIds: Array.from(current) };
    });
  };

  return (
    <div className="tab-content transfer-pane">
      <div className="transfer-hero">
        <div className="transfer-hero-icon">
          <Icon name="share-2" size={22} aria-hidden />
        </div>
        <div className="transfer-hero-copy">
          <h3>Template & Library Transfer</h3>
          <p>
            Share templates, terminology, test measures, and writing styles with another LocalScribe user using one portable file.
          </p>
        </div>
        <div className="transfer-hero-illustration" aria-hidden>
          <Icon name="laptop" size={30} />
          <div className="transfer-hero-dots" />
          <div className="transfer-hero-doc">
            <Icon name="file-json" size={18} />
          </div>
          <div className="transfer-hero-dots" />
          <Icon name="laptop" size={30} />
        </div>
      </div>

      {status ? (
        <div className={`transfer-status transfer-status-${status.kind}`}>
          <strong>{status.message}</strong>
          {status.details?.length ? (
            <div className="transfer-status-details">
              {status.details.map(detail => <div key={detail}>{detail}</div>)}
            </div>
          ) : null}
        </div>
      ) : null}

      {workflow === 'home' ? (
        <div className="transfer-actions-grid transfer-home-grid">
          <section className="transfer-card transfer-choice-card">
            <div className="transfer-choice-topline">Share with another user</div>
            <h4>Export Templates, Libraries & Styles</h4>
            <p>Create a LocalScribe transfer file. Drafts, notes, audio, attachments, paths, logs, and history stay out.</p>
            <div className="transfer-mini-summary">
              <span>{plural(exportCounts.templates, 'template')}</span>
              <span>{plural(exportCounts.terminologyEntries, 'term', 'terms')}</span>
              <span>{plural(exportCounts.testMeasures, 'test')}</span>
              <span>{plural(exportCounts.writingStyles, 'style')}</span>
              <span>{plural(exportCounts.templateStylePairings, 'pairing')}</span>
            </div>
            <button
              className="r-button primary"
              onClick={() => {
                void refreshInventory();
                setWorkflow('export');
                setStatus(null);
              }}
              disabled={loading}
            >
              Choose what to export
            </button>
          </section>

          <section className="transfer-card transfer-choice-card">
            <div className="transfer-choice-topline">Bring items into this app</div>
            <h4>Import Templates, Libraries & Styles</h4>
            <p>Open a `.localscribe-pack` file, preview it, and copy only the items you want into LocalScribe.</p>
            <div className="transfer-muted">
              Imported items are copied into app data. The original file is not linked.
            </div>
            <button className="r-button primary" onClick={handleChooseImport} disabled={loading}>
              Choose file to import
            </button>
          </section>

          {importSummary ? (
            <div className="transfer-summary-card transfer-home-summary">
              <strong>Last import summary</strong>
              <div>Imported: {plural(importSummary.imported.templates, 'template')}, {plural(importSummary.imported.terminologyEntries, 'terminology entry', 'terminology entries')}, {plural(importSummary.imported.testMeasures, 'test measure')}, {plural(importSummary.imported.writingStyles, 'writing style')}, {plural(importSummary.imported.templateStylePairings, 'pairing')}.</div>
              <div>Skipped duplicates: {plural(importSummary.skipped.duplicateTemplates, 'template')}, {plural(importSummary.skipped.duplicateTerminologyEntries, 'terminology entry', 'terminology entries')}, {plural(importSummary.skipped.duplicateTestMeasures, 'test measure')}, {plural(importSummary.skipped.duplicateWritingStyles, 'writing style')}, {plural(importSummary.skipped.duplicateTemplateStylePairings, 'pairing')}.</div>
              {importSummary.skipped.alreadyPairedTemplateStylePairings ? (
                <div>Skipped already-paired: {plural(importSummary.skipped.alreadyPairedTemplateStylePairings, 'pairing')}.</div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {workflow === 'export' ? (
        <section className="transfer-card transfer-workflow-card">
          <div className="transfer-card-header">
            <div className="transfer-heading-group">
              <div className="transfer-heading-icon">
                <Icon name="layers" size={18} aria-hidden />
              </div>
              <div>
              <h4>Export Templates, Libraries & Styles</h4>
              <p>Pick what should go into this LocalScribe transfer file.</p>
              </div>
            </div>
            <div className="transfer-header-actions">
              <button className="r-button secondary btn-sm" onClick={refreshInventory} disabled={loading}>
                Refresh
              </button>
              <button className="r-button secondary btn-sm" onClick={() => setWorkflow('home')} disabled={loading}>
                Back
              </button>
            </div>
          </div>

          <div className="transfer-stats-grid">
            <StatCard icon="file-text" value={String(exportCounts.templates)} label="Templates" />
            <StatCard icon="book-open" value={String(exportCounts.terminologyEntries)} label="Terminology entries" />
            <StatCard icon="ruler" value={String(exportCounts.testMeasures)} label="Test measures" />
            <StatCard icon="palette" value={String(exportCounts.writingStyles)} label="Writing styles" />
            <StatCard icon="link" value={String(exportCounts.templateStylePairings)} label="Pairings" />
          </div>

          <div className="transfer-toolbar-row">
            <button className="r-button primary transfer-primary-action" onClick={handleExport} disabled={exportDisabled}>
              Export selected
            </button>
            <div className="transfer-button-row">
              <button
                className="r-button secondary btn-sm"
                onClick={() => inventory && setExportSelection({
                  ...makeExportSelection(inventory, true),
                  terminologyEntryIds: inventory.terminologyCategories.flatMap((category) => category.entries.map((entry) => entry.id)),
                })}
                disabled={!inventory || loading}
              >
                Select all
              </button>
              <button
                className="r-button secondary btn-sm"
                onClick={() => inventory && setExportSelection(buildRecommendedExportSelection(inventory, templateStore.templates, styleCardsStore.styleCards))}
                disabled={!inventory || loading}
              >
                My additions & edits
              </button>
              <button
                className="r-button secondary btn-sm"
                onClick={() => inventory && setExportSelection({
                  ...makeExportSelection(inventory, false),
                  terminologyEntryIds: [],
                })}
                disabled={!inventory || loading}
              >
                Clear all
              </button>
            </div>
          </div>

          <div className="transfer-section-list">
            <div className="transfer-section">
              <div className="transfer-section-title">
                <span>Templates</span>
                <span className="transfer-section-count">{selectedCountLabel(exportCounts.templates)}</span>
              </div>
              {(() => {
                const templatesByCategory = inventory?.templates.reduce((acc, template: TemplateSpec) => {
                  const category = template.category || 'Misc';
                  if (!acc.has(category)) acc.set(category, []);
                  acc.get(category)!.push(template);
                  return acc;
                }, new Map<string, TemplateSpec[]>()) || new Map<string, TemplateSpec[]>();
                return Array.from(templatesByCategory.entries()).map(([category, templates]) => {
                  const selectedCount = templates.filter((t: TemplateSpec) => exportSelection.templateKeys.includes(t.key)).length;
                  const expanded = expandedExportTemplateCategories.includes(category);
                  return (
                    <div key={category} className="transfer-category-block">
                      <div className="transfer-category-row">
                        <ToggleRow
                          checked={selectedCount > 0}
                          label={category}
                          detail={`${selectedCount}/${templates.length} selected`}
                          onChange={(checked) => {
                            const keys = templates.map((t: TemplateSpec) => t.key);
                            setExportSelection(prev => ({
                              ...prev,
                              templateKeys: checked
                                ? Array.from(new Set([...prev.templateKeys, ...keys]))
                                : prev.templateKeys.filter(key => !keys.includes(key)),
                            }));
                          }}
                        />
                        <button
                          className="transfer-expand-button"
                          type="button"
                          onClick={() => toggleExpanded(category, expandedExportTemplateCategories, setExpandedExportTemplateCategories)}
                        >
                          {expanded ? 'Hide' : 'Show'}
                        </button>
                      </div>
                      {expanded ? (
                        <div className="transfer-nested-list">
                          {templates.map((template: TemplateSpec) => (
                            <ToggleRow
                              key={template.key}
                              checked={exportSelection.templateKeys.includes(template.key)}
                              label={template.name}
                              badge={template.key.startsWith('custom-') || template.key.startsWith('imported-template-') ? 'Custom' : undefined}
                              onChange={(checked) => toggleExportTemplate(template.key, checked)}
                            />
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                });
              })()}
            </div>

            <div className="transfer-section">
              <div className="transfer-section-title">
                <span>Terminology Categories</span>
                <span className="transfer-section-count">{selectedCountLabel(exportCounts.terminologyEntries)}</span>
              </div>
              {inventory?.terminologyCategories.map(category => {
                const selectedCount = category.entries.filter((entry) => (exportSelection.terminologyEntryIds || []).includes(entry.id)).length;
                return (
                  <ToggleRow
                    key={category.name}
                    checked={selectedCount > 0}
                    label={category.name}
                    detail={`${selectedCount}/${category.entries.length} selected`}
                    onChange={(checked) => toggleExportCategory(category.name, checked)}
                  />
                );
              })}
            </div>

            <div className="transfer-section">
              <div className="transfer-section-title">
                <span>Test Measures</span>
                <span className="transfer-section-count">{selectedCountLabel(exportCounts.testMeasures)}</span>
              </div>
              {exportMeasuresByCategory.map(([category, measures]) => {
                const ids = measures.map(getTestMeasureId);
                const selectedCount = ids.filter(id => exportSelection.testMeasureIds.includes(id)).length;
                const expanded = expandedExportMeasureCategories.includes(category);
                return (
                  <div key={category} className="transfer-category-block">
                    <div className="transfer-category-row">
                      <ToggleRow
                        checked={selectedCount > 0}
                        label={category}
                        detail={`${selectedCount}/${measures.length} selected`}
                        onChange={(checked) => setExportMeasureCategory(category, checked)}
                      />
                      <button
                        className="transfer-expand-button"
                        type="button"
                        onClick={() => toggleExpanded(category, expandedExportMeasureCategories, setExpandedExportMeasureCategories)}
                      >
                        {expanded ? 'Hide' : 'Show'}
                      </button>
                    </div>
                    {expanded ? (
                      <div className="transfer-nested-list">
                        {measures.map(measure => {
                          const id = getTestMeasureId(measure);
                          return (
                            <ToggleRow
                              key={id}
                              checked={exportSelection.testMeasureIds.includes(id)}
                              label={measure.metadata.name || measure.key}
                              detail={measure.key}
                              onChange={(checked) => toggleExportMeasure(id, checked)}
                            />
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>

            <div className="transfer-section">
              <div className="transfer-section-title">
                <span>Writing Styles</span>
                <span className="transfer-section-count">{selectedCountLabel(exportCounts.writingStyles)}</span>
              </div>
              {inventory?.writingStyles.map((style: LocalScribeTransferWritingStyle) => (
                <ToggleRow
                  key={style.id}
                  checked={exportSelection.writingStyleIds.includes(style.id)}
                  label={style.name}
                  detail={style.description || 'Custom writing style'}
                  onChange={(checked) => toggleExportWritingStyle(style.id, checked)}
                />
              ))}
            </div>

            <div className="transfer-section">
              <div className="transfer-section-title">
                <span>Template Style Pairings</span>
                <span className="transfer-section-count">{selectedCountLabel(exportCounts.templateStylePairings)}</span>
              </div>
              {inventory?.templateStylePairings.map((pairing: LocalScribeTransferTemplateStylePairing) => {
                const style = exportStylesById.get(pairing.writingStyleId);
                return (
                  <ToggleRow
                    key={pairing.id}
                    checked={exportSelection.templateStylePairingIds.includes(pairing.id)}
                    label={pairingLabel(pairing)}
                    detail={style ? 'Uses included writing style' : 'Uses built-in writing style'}
                    onChange={(checked) => toggleExportTemplateStylePairing(pairing.id, checked)}
                  />
                );
              })}
            </div>
          </div>
        </section>
      ) : null}

      {workflow === 'import' ? (
        <section className="transfer-card transfer-workflow-card">
          <div className="transfer-card-header">
            <div className="transfer-heading-group">
              <div>
                <h4>Review Import</h4>
                <p>Choose what to bring into LocalScribe.</p>
              </div>
            </div>
            <div className="transfer-header-actions">
              <button
                className="r-button primary btn-sm"
                onClick={handleImport}
                disabled={loading || !importPreview || transferTotal(effectiveImportCounts) === 0 || allItemsAreDuplicates}
              >
                Import selected
              </button>
              <button className="r-button secondary btn-sm" onClick={() => {
                setImportPreview(null);
                setWorkflow('home');
                setStatus(null);
              }} disabled={loading}>
                Back
              </button>
            </div>
          </div>

          {importPreview ? (
            <>
              {transferTotal(importPreview.counts) === 0 ? (
                <div className="transfer-status transfer-status-info transfer-status-compact" style={{ marginBottom: '1rem' }}>
                  <strong>This file contains no items to import</strong>
                </div>
              ) : allItemsAreDuplicates ? (
                <div className="transfer-status transfer-status-info transfer-status-compact" style={{ marginBottom: '1rem' }}>
                  <strong>All items in this file are duplicates</strong>
                </div>
              ) : transferTotal(effectiveImportCounts) === 0 && hasNonDuplicateItems ? (
                <div className="transfer-status transfer-status-info transfer-status-compact" style={{ marginBottom: '1rem' }}>
                  <strong>No items selected for import</strong>
                </div>
              ) : null}
              <div className="transfer-import-summary">
                <div className="transfer-pack-name">{importPreview.file.name || 'LocalScribe transfer file'}</div>
                <div className="transfer-stats-grid transfer-stats-grid-import">
                  <StatCard icon="file-text" value={String(importPreview.counts.templates)} label="Templates" />
                  <StatCard icon="folders" value={String(importPreview.counts.terminologyCategories)} label="Term categories" />
                  <StatCard icon="book-open" value={String(importPreview.counts.terminologyEntries)} label="Terminology entries" />
                  <StatCard icon="ruler" value={String(importPreview.counts.testMeasures)} label="Test measures" />
                  <StatCard icon="palette" value={String(importPreview.counts.writingStyles)} label="Writing styles" />
                  <StatCard icon="link" value={String(importPreview.counts.templateStylePairings)} label="Pairings" />
                </div>
                {transferTotal(effectiveImportCounts) > 0 ? (
                  <div className="transfer-muted">
                    Selected now: {plural(effectiveImportCounts.templates, 'template')}, {plural(effectiveImportCounts.terminologyEntries, 'terminology entry', 'terminology entries')}, {plural(effectiveImportCounts.testMeasures, 'test measure')}, {plural(effectiveImportCounts.writingStyles, 'writing style')}, {plural(effectiveImportCounts.templateStylePairings, 'importable pairing')}.
                  </div>
                ) : null}
              </div>

              <div className="transfer-section-list transfer-import-list">
                <div className="transfer-section">
                  <div className="transfer-section-title">
                    <span>Templates</span>
                    <span className="transfer-section-count">{selectedCountLabel(importCounts.templates)}</span>
                  </div>
                  {(() => {
                    const templatesByCategory = importPreview.inventory.templates.reduce((acc, template: TemplateSpec) => {
                      const category = template.category || 'Misc';
                      if (!acc.has(category)) acc.set(category, []);
                      acc.get(category)!.push(template);
                      return acc;
                    }, new Map<string, TemplateSpec[]>());
                    return Array.from(templatesByCategory.entries()).map(([category, templates]) => {
                      const selectedCount = templates.filter((t: TemplateSpec) => importSelection.templateKeys.includes(t.key)).length;
                      const duplicateCount = templates.filter((t: TemplateSpec) => duplicateTemplates.has(t.key)).length;
                      const expanded = expandedImportTemplateCategories.includes(category);
                      const allTemplatesInCategoryAreDuplicates = templates.length > 0 && duplicateCount === templates.length;
                      return (
                        <div key={category} className="transfer-category-block">
                          <div className="transfer-category-row">
                            <ToggleRow
                              checked={selectedCount > 0}
                              disabled={allItemsAreDuplicates || allTemplatesInCategoryAreDuplicates}
                              label={category}
                              detail={`${selectedCount}/${templates.length} selected${duplicateCount ? `, ${duplicateCount} duplicate` : ''}`}
                              onChange={(checked) => {
                                const keys = templates.map((t: TemplateSpec) => t.key);
                                setImportSelection(prev => ({
                                  ...prev,
                                  templateKeys: checked
                                    ? Array.from(new Set([...prev.templateKeys, ...keys]))
                                    : prev.templateKeys.filter(key => !keys.includes(key)),
                                }));
                              }}
                            />
                            <button
                              className="transfer-expand-button"
                              type="button"
                              onClick={() => toggleExpanded(category, expandedImportTemplateCategories, setExpandedImportTemplateCategories)}
                            >
                              {expanded ? 'Hide' : 'Show'}
                            </button>
                          </div>
                          {expanded ? (
                            <div className="transfer-nested-list">
                              {templates.map((template: TemplateSpec) => (
                                <ToggleRow
                                  key={template.key}
                                  checked={importSelection.templateKeys.includes(template.key)}
                                  disabled={duplicateTemplates.has(template.key) || allItemsAreDuplicates}
                                  label={template.name}
                                  badge={duplicateTemplates.has(template.key) ? 'Duplicate' : undefined}
                                  onChange={(checked) => toggleImportTemplate(template.key, checked)}
                                />
                              ))}
                            </div>
                          ) : null}
                        </div>
                      );
                    });
                  })()}
                </div>

                <div className="transfer-section">
                  <div className="transfer-section-title">
                    <span>Terminology Categories</span>
                    <span className="transfer-section-count">{selectedCountLabel(importCounts.terminologyEntries)}</span>
                  </div>
                  {importPreview.inventory.terminologyCategories.map(category => {
                    const selectedCount = category.entries.filter(entry => (importSelection.terminologyEntryIds || []).includes(entry.id)).length;
                    const duplicateCount = category.entries.filter(entry => duplicateTerms.has(entry.id)).length;
                    const expanded = expandedImportTerminologyCategories.includes(category.name);
                    const allEntriesInCategoryAreDuplicates = category.entries.length > 0 && duplicateCount === category.entries.length;
                    return (
                      <div key={category.name} className="transfer-category-block">
                        <div className="transfer-category-row">
                          <ToggleRow
                            checked={selectedCount > 0}
                            disabled={allItemsAreDuplicates || allEntriesInCategoryAreDuplicates}
                            label={category.name}
                            detail={`${selectedCount}/${category.entries.length} selected${duplicateCount ? `, ${duplicateCount} duplicate` : ''}`}
                            onChange={(checked) => toggleImportCategory(category.name, checked)}
                          />
                          <button
                            className="transfer-expand-button"
                            type="button"
                            onClick={() => toggleExpanded(category.name, expandedImportTerminologyCategories, setExpandedImportTerminologyCategories)}
                          >
                            {expanded ? 'Hide' : 'Show'}
                          </button>
                        </div>
                        {expanded ? (
                          <div className="transfer-nested-list">
                            {category.entries.map(entry => (
                              <ToggleRow
                                key={entry.id}
                                checked={(importSelection.terminologyEntryIds || []).includes(entry.id)}
                                disabled={duplicateTerms.has(entry.id) || allItemsAreDuplicates}
                                label={entry.canonical}
                                detail={(entry.aliases || []).join(', ') || 'No aliases'}
                                badge={duplicateTerms.has(entry.id) ? 'Duplicate' : undefined}
                                onChange={(checked) => toggleImportTerminologyEntry(entry.id, checked)}
                              />
                            ))}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>

                <div className="transfer-section">
                  <div className="transfer-section-title">
                    <span>Test Measures</span>
                    <span className="transfer-section-count">{selectedCountLabel(importCounts.testMeasures)}</span>
                  </div>
                  {importMeasuresByCategory.map(([category, measures]) => {
                    const ids = measures.map(getTestMeasureId);
                    const selectedCount = ids.filter(id => importSelection.testMeasureIds.includes(id)).length;
                    const duplicateCount = ids.filter(id => duplicateMeasures.has(id)).length;
                    const expanded = expandedImportMeasureCategories.includes(category);
                    const allMeasuresInCategoryAreDuplicates = measures.length > 0 && duplicateCount === measures.length;
                    return (
                      <div key={category} className="transfer-category-block">
                        <div className="transfer-category-row">
                          <ToggleRow
                            checked={selectedCount > 0}
                            disabled={allItemsAreDuplicates || allMeasuresInCategoryAreDuplicates}
                            label={category}
                            detail={`${selectedCount}/${measures.length} selected${duplicateCount ? `, ${duplicateCount} duplicate` : ''}`}
                            onChange={(checked) => setImportMeasureCategory(category, checked)}
                          />
                          <button
                            className="transfer-expand-button"
                            type="button"
                            onClick={() => toggleExpanded(category, expandedImportMeasureCategories, setExpandedImportMeasureCategories)}
                          >
                            {expanded ? 'Hide' : 'Show'}
                          </button>
                        </div>
                        {expanded ? (
                          <div className="transfer-nested-list">
                            {measures.map(measure => {
                              const id = getTestMeasureId(measure);
                              return (
                                <ToggleRow
                                  key={id}
                                  checked={importSelection.testMeasureIds.includes(id)}
                                  disabled={duplicateMeasures.has(id) || allItemsAreDuplicates}
                                  label={measure.metadata.name || measure.key}
                                  detail={measure.key}
                                  badge={duplicateMeasures.has(id) ? 'Duplicate' : undefined}
                                  onChange={(checked) => toggleImportMeasure(id, checked)}
                                />
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>

                <div className="transfer-section">
                  <div className="transfer-section-title">
                    <span>Writing Styles</span>
                    <span className="transfer-section-count">{selectedCountLabel(importCounts.writingStyles)}</span>
                  </div>
                  {importPreview.inventory.writingStyles.map((style: LocalScribeTransferWritingStyle) => (
                    <ToggleRow
                      key={style.id}
                      checked={importSelection.writingStyleIds.includes(style.id)}
                      disabled={duplicateWritingStyles.has(style.id) || allItemsAreDuplicates}
                      label={style.name}
                      detail={style.description || 'Custom writing style'}
                      badge={duplicateWritingStyles.has(style.id) ? 'Duplicate' : undefined}
                      onChange={(checked) => toggleImportWritingStyle(style.id, checked)}
                    />
                  ))}
                </div>

                <div className="transfer-section">
                  <div className="transfer-section-title">
                    <span>Template Style Pairings</span>
                    <span className="transfer-section-count">{selectedCountLabel(importCounts.templateStylePairings)}</span>
                  </div>
                  {importPreview.inventory.templateStylePairings.map((pairing: LocalScribeTransferTemplateStylePairing) => {
                    const disabled = duplicatePairings.has(pairing.id) || !canResolveImportPairing(pairing) || allItemsAreDuplicates;
                    const detail = disabled && !duplicatePairings.has(pairing.id) && !allItemsAreDuplicates
                      ? 'Needs matching template and writing style'
                      : 'Connects template to writing style';
                    return (
                      <ToggleRow
                        key={pairing.id}
                        checked={importSelection.templateStylePairingIds.includes(pairing.id)}
                        disabled={disabled}
                        label={pairingLabel(pairing)}
                        detail={detail}
                        badge={duplicatePairings.has(pairing.id) ? 'Duplicate' : disabled ? 'Unavailable' : undefined}
                        onChange={(checked) => toggleImportTemplateStylePairing(pairing.id, checked)}
                      />
                    );
                  })}
                </div>
              </div>
            </>
          ) : (
            <div className="transfer-empty-state">
              <Icon name="file-json" size={22} aria-hidden />
              <div>
                <strong>No transfer file selected</strong>
                <p>Importing copies selected items into LocalScribe. It does not link to the file in Downloads, Desktop, or a drive.</p>
              </div>
            </div>
          )}

          {importSummary ? (
            <div className="transfer-summary-card">
              <strong>Last import summary</strong>
              <div>Imported: {plural(importSummary.imported.templates, 'template')}, {plural(importSummary.imported.terminologyEntries, 'terminology entry', 'terminology entries')}, {plural(importSummary.imported.testMeasures, 'test measure')}, {plural(importSummary.imported.writingStyles, 'writing style')}, {plural(importSummary.imported.templateStylePairings, 'pairing')}.</div>
              <div>Skipped duplicates: {plural(importSummary.skipped.duplicateTemplates, 'template')}, {plural(importSummary.skipped.duplicateTerminologyEntries, 'terminology entry', 'terminology entries')}, {plural(importSummary.skipped.duplicateTestMeasures, 'test measure')}, {plural(importSummary.skipped.duplicateWritingStyles, 'writing style')}, {plural(importSummary.skipped.duplicateTemplateStylePairings, 'pairing')}.</div>
              {importSummary.skipped.unresolvedTemplateStylePairings ? (
                <div>Skipped unresolved pairings: {plural(importSummary.skipped.unresolvedTemplateStylePairings, 'pairing')}.</div>
              ) : null}
              {importSummary.skipped.alreadyPairedTemplateStylePairings ? (
                <div>Skipped already-paired: {plural(importSummary.skipped.alreadyPairedTemplateStylePairings, 'pairing')}.</div>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
});

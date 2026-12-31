import React, { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import { BrainCircuit, Clock, PenTool, Calendar } from 'lucide-react';
import { Header } from './components/Layout/Header';
import { BottomNav } from './components/Layout/BottomNav';
import { QuickAddBar } from './components/Vocab/QuickAddBar';
import { VocabFilter } from './components/Vocab/VocabFilter';
import { VocabList } from './components/Vocab/VocabList';
import { VocabEditModal } from './components/Vocab/VocabEditModal';
import { FlashcardQuiz } from './components/Quiz/FlashcardQuiz';
import { SentenceBuilder } from './components/SentenceBuilder/SentenceBuilder';
import { DiaryView } from './components/Diary/DiaryView';
import { SettingsModal } from './components/Settings/SettingsModal';
import type {
  VocabItem,
  VocabDatabase,
  AppSettings,
  SyncStatusState,
  FilterLanguage,
  FilterType,
  SortOption,
  ViewMode,
  SentencePracticeLog,
  Language,
} from './types/vocab';
import type { DiaryItem, DiarySuggestedVocab } from './types/diary';
import {
  getStoredSettings,
  saveStoredSettings,
  getCachedVocab,
  setCachedVocab,
  getCachedSentenceHistory,
  setCachedSentenceHistory,
  getCachedDiary,
  setCachedDiary,
  markDeleted,
} from './services/storage';
import type { SyncItems } from './services/githubSync';
import type { SyncKind } from './services/storage';
import { ListSync } from './services/listSync';
import { analyzeVocabularyBatch } from './services/gemini';
import { isDuplicateVocab } from './services/vocabUtils';
import { getDesktop } from './services/desktopBridge';

// 解説ワークベンチ(PDF.js / TipTap を含むため、開いたときだけ読み込む)
const ExplainView = lazy(() => import('./components/Explain/ExplainView'));
const TeachingPractice = lazy(() => import('./components/Teaching/TeachingPractice'));
// ポモドーロ・今日のタスク・振り返り(デスクトップ版のみ)
const StudyView = lazy(() => import('./components/Study/StudyView'));
const TimerChip = lazy(() => import('./components/Study/TimerChip'));

const PAGE_SIZE = 20;

export const App: React.FC = () => {
  const [settings, setSettings] = useState<AppSettings>(getStoredSettings);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [vocabList, setVocabList] = useState<VocabDatabase>(getCachedVocab);
  const [sentenceHistory, setSentenceHistory] = useState<SentencePracticeLog[]>(getCachedSentenceHistory);
  const [diaryList, setDiaryList] = useState<DiaryItem[]>(getCachedDiary);

  const [syncStatus, setSyncStatus] = useState<SyncStatusState>(() => {
    const s = getStoredSettings();
    return s.githubToken && s.repoOwner && s.repoName ? 'synced' : 'unconfigured';
  });
  const [lastSyncedAt, setLastSyncedAt] = useState<string | undefined>(undefined);
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);

  const [currentView, setCurrentView] = useState<ViewMode>('list');
  
  // 追加処理中および進捗表示
  const [isAdding, setIsAdding] = useState(false);
  const [addingProgressText, setAddingProgressText] = useState<string | undefined>(undefined);

  const [editingItem, setEditingItem] = useState<VocabItem | null>(null);

  // 一覧の最新の値。同期は、画面の再描画を待たずにここから読み書きする
  const listsRef = useRef<{ [K in SyncKind]: SyncItems[K][] }>({ vocab: vocabList, sentence: sentenceHistory, diary: diaryList });
  const settingsRef = useRef(settings);

  /** 一覧を差し替える(画面・端末内の控え・最新の値を、まとめて更新する) */
  const setList = useCallback(<K extends SyncKind>(kind: K, list: SyncItems[K][]) => {
    (listsRef.current as Record<SyncKind, unknown>)[kind] = list;
    if (kind === 'vocab') {
      setVocabList(list as VocabDatabase);
      setCachedVocab(list as VocabDatabase);
    } else if (kind === 'sentence') {
      setSentenceHistory(list as SentencePracticeLog[]);
      setCachedSentenceHistory(list as SentencePracticeLog[]);
    } else {
      setDiaryList(list as DiaryItem[]);
      setCachedDiary(list as DiaryItem[]);
    }
  }, []);

  const [listSync] = useState(
    () =>
      new ListSync({
        getSettings: () => settingsRef.current,
        getList: kind => listsRef.current[kind],
        applyList: setList,
      })
  );

  // フィルター・ソート
  const [filterLang, setFilterLang] = useState<FilterLanguage>('all');
  const [filterType, setFilterType] = useState<FilterType>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortOption, setSortOption] = useState<SortOption>('created_desc');

  // ページネーション
  const [currentPage, setCurrentPage] = useState(1);

  // トースト通知
  const [toast, setToast] = useState<{ message: string; type: 'info' | 'success' | 'error' } | null>(null);

  const showToast = useCallback((message: string, type: 'info' | 'success' | 'error' = 'info') => {
    setToast({ message, type });
    setTimeout(() => {
      setToast(prev => (prev?.message === message ? null : prev));
    }, 3500);
  }, []);

  // 通信中の件数。すべて終わったときに「同期済」にする
  const activeSyncsRef = useRef(0);
  const syncErrorRef = useRef<string | undefined>(undefined);

  /** 同期の状態表示をまとめて扱う。失敗したら、その理由を返す(成功なら undefined) */
  const trackSync = useCallback(async (jobs: Promise<void>[]): Promise<string | undefined> => {
    if (activeSyncsRef.current === 0) syncErrorRef.current = undefined;
    activeSyncsRef.current++;
    setSyncStatus('syncing');
    const results = await Promise.allSettled(jobs);
    const failed = results.find(r => r.status === 'rejected');
    let message: string | undefined;
    if (failed) {
      console.error('Sync failed', failed.reason);
      message = (failed.reason as Error)?.message || '通信に失敗しました';
      syncErrorRef.current = message;
    }
    activeSyncsRef.current--;
    if (activeSyncsRef.current === 0) {
      setErrorMessage(syncErrorRef.current);
      setSyncStatus(syncErrorRef.current ? 'error' : 'synced');
      if (!syncErrorRef.current) setLastSyncedAt(new Date().toISOString());
    }
    return message;
  }, []);

  const syncWithRemote = useCallback(async (showNotification = false) => {
    const s = settingsRef.current;
    if (!s.githubToken || !s.repoOwner || !s.repoName) {
      setSyncStatus('unconfigured');
      return;
    }
    const error = await trackSync([listSync.refresh('vocab'), listSync.refresh('sentence'), listSync.refresh('diary')]);
    if (!showNotification) return;
    if (error) showToast(`同期エラー: ${error}`, 'error');
    else showToast('GitHubと同期しました', 'success');
  }, [listSync, showToast, trackSync]);

  useEffect(() => {
    settingsRef.current = settings;
    syncWithRemote(false);
  }, [syncWithRemote, settings]);

  useEffect(() => {
    const handleFocus = () => {
      syncWithRemote(false);
    };

    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [syncWithRemote]);

  /** 一覧を変更して、GitHub に送る。送れなくても端末内には残り、次の同期で送り直す */
  const updateList = useCallback(async <K extends SyncKind>(
    kind: K,
    change: (current: SyncItems[K][]) => SyncItems[K][],
    commitMessage: string
  ) => {
    setList(kind, change(listsRef.current[kind]));
    const job = listSync.save(kind, commitMessage);
    const s = settingsRef.current;
    if (!s.githubToken || !s.repoOwner || !s.repoName) {
      setSyncStatus('unconfigured');
      await job;
      return;
    }
    const error = await trackSync([job]);
    if (error) {
      const label = { vocab: '単語帳', sentence: '作文履歴', diary: '日記' }[kind];
      showToast(`${label}をGitHubに送れませんでした（端末内には保存済み）: ${error}`, 'error');
    }
  }, [listSync, setList, showToast, trackSync]);

  // フィルター・ソート変更時にページを1に戻す
  useEffect(() => {
    setCurrentPage(1);
  }, [filterLang, filterType, searchQuery, sortOption]);

  // 単語の追加（単一または一括）
  const handleAddVocab = async (sourceText: string, preferredLang: 'auto' | 'en' | 'pt') => {
    if (!settings.geminiApiKey) {
      setIsSettingsOpen(true);
      showToast('Gemini API Keyを設定してください', 'info');
      return;
    }

    const rawLines = sourceText.split('\n').map(s => s.trim()).filter(Boolean);
    if (rawLines.length === 0) return;

    setIsAdding(true);
    setAddingProgressText(rawLines.length > 1 ? `0 / ${rawLines.length} 件 解析中...` : 'AI解析中...');

    try {
      const analysisList = await analyzeVocabularyBatch(
        rawLines,
        settings.geminiApiKey,
        preferredLang,
        settings.defaultLanguage || 'en',
        (current, total) => {
          setAddingProgressText(`${current} / ${total} 件 解析中...`);
        }
      );

      const now = new Date().toISOString();
      const newItems: VocabItem[] = analysisList.map((analysis, idx) => ({
        id: typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `item-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
        language: analysis.language,
        type: analysis.type,
        sourceText: rawLines[idx] || analysis.term,
        term: analysis.term,
        meaning: analysis.meaning,
        explanation: analysis.explanation,
        exampleSentence: analysis.example_sentence,
        exampleTranslation: analysis.example_translation,
        proficiency: 0,
        nextReviewAt: now,
        createdAt: now,
        updatedAt: now,
      }));

      // 重複チェック（日英セット照合で多義語・同義語は許容し、完全重複のみ除外）
      const uniqueNewItems: VocabItem[] = [];
      const duplicateItems: VocabItem[] = [];

      for (const item of newItems) {
        const isDup =
          vocabList.some(existing => isDuplicateVocab(existing, item)) ||
          uniqueNewItems.some(alreadyAdded => isDuplicateVocab(alreadyAdded, item));

        if (isDup) {
          duplicateItems.push(item);
        } else {
          uniqueNewItems.push(item);
        }
      }

      // すべて重複している場合はスキップして通知
      if (uniqueNewItems.length === 0) {
        if (newItems.length === 1) {
          const dup = duplicateItems[0];
          showToast(`「${dup.term}」（${dup.meaning}）は既に単語帳に登録されています`, 'info');
        } else {
          showToast('入力された単語はすべて既に単語帳に登録されています', 'info');
        }
        return;
      }

      if (newItems.length === 1) {
        showToast(`「${uniqueNewItems[0].term}」を追加しました`, 'success');
      } else if (duplicateItems.length > 0) {
        showToast(
          `${uniqueNewItems.length}件を追加しました（${duplicateItems.length}件は登録済みのためスキップ）`,
          'success'
        );
      } else {
        showToast(`${uniqueNewItems.length}件の単語を一括追加しました`, 'success');
      }

      const commitMsg = uniqueNewItems.length === 1
        ? `feat(vocab): add "${uniqueNewItems[0].term}"`
        : `feat(vocab): batch add ${uniqueNewItems.length} items`;

      await updateList('vocab', list => [...uniqueNewItems, ...list], commitMsg);
    } catch (err: unknown) {
      const e = err as Error;
      console.error('Failed to add vocab', e);
      showToast(e.message || '単語の追加に失敗しました', 'error');
      throw e;
    } finally {
      setIsAdding(false);
      setAddingProgressText(undefined);
    }
  };

  const handleSaveEdit = (updatedItem: VocabItem) => {
    showToast(`「${updatedItem.term}」を更新しました`, 'success');
    void updateList(
      'vocab',
      list => list.map(item => (item.id === updatedItem.id ? updatedItem : item)),
      `fix(vocab): update "${updatedItem.term}"`
    );
  };

  const handleDeleteItem = (id: string) => {
    const target = vocabList.find(i => i.id === id);
    markDeleted('vocab', id);
    showToast(`「${target?.term || '単語'}」を削除しました`, 'info');
    void updateList('vocab', list => list.filter(item => item.id !== id), `refactor(vocab): remove "${target?.term || id}"`);
  };

  const handleUpdateFromQuiz = useCallback((updatedItem: VocabItem) => {
    void updateList(
      'vocab',
      list => list.map(item => (item.id === updatedItem.id ? updatedItem : item)),
      `sync: review "${updatedItem.term}" (level ${updatedItem.proficiency})`
    );
  }, [updateList]);

  // 瞬間作文モード: 合格時の処理（習熟度+1、間隔反復で次次回日設定、リモート同期）
  const handleSentencePass = useCallback((items: VocabItem[]) => {
    const itemIds = new Set(items.map(i => i.id));
    const now = new Date();
    const intervals = [0, 1, 3, 7, 14, 30];

    void updateList('vocab', list => list.map(item => {
      if (!itemIds.has(item.id)) return item;
      const curProf = item.proficiency ?? 0;
      const newProf = Math.min(curProf + 1, 5);
      const days = intervals[newProf] || 1;
      const nextDate = new Date();
      nextDate.setDate(nextDate.getDate() + days);

      return {
        ...item,
        proficiency: newProf,
        nextReviewAt: nextDate.toISOString(),
        updatedAt: now.toISOString(),
      };
    }), `sync(sentence): pass challenge for ${items.map(i => i.term).join(', ')}`);

    showToast(`合格！${items.length}語の習熟度を上げました`, 'success');
  }, [updateList, showToast]);

  // 瞬間作文モード: 不合格時の処理（復習予定日を即座にリセット、リモート同期）
  const handleSentenceFail = useCallback((items: VocabItem[]) => {
    const itemIds = new Set(items.map(i => i.id));
    const now = new Date().toISOString();

    void updateList('vocab', list => list.map(item => {
      if (!itemIds.has(item.id)) return item;
      return {
        ...item,
        nextReviewAt: now,
        updatedAt: now,
      };
    }), `sync(sentence): retry challenge for ${items.map(i => i.term).join(', ')}`);
  }, [updateList]);

  // 瞬間作文モード: 添削文を単語帳の例文として上書き保存
  const handleSaveSentenceExample = useCallback((wordId: string, newSentence: string, newTranslation?: string) => {
    const now = new Date().toISOString();
    const targetTerm = listsRef.current.vocab.find(v => v.id === wordId)?.term ?? '';

    void updateList('vocab', list => list.map(item => {
      if (item.id !== wordId) return item;
      return {
        ...item,
        exampleSentence: newSentence,
        exampleTranslation: newTranslation || item.exampleTranslation,
        updatedAt: now,
      };
    }), `fix(vocab): update example for "${targetTerm || wordId}"`);

    showToast(`「${targetTerm}」の例文を更新しました`, 'success');
  }, [updateList, showToast]);

  // 瞬間作文モード: 作文履歴の追加＆GitHub同期
  const handleSaveSentenceLog = useCallback((newLog: SentencePracticeLog) => {
    void updateList(
      'sentence',
      list => [newLog, ...list.filter(l => l.id !== newLog.id)],
      `feat(sentence): record practice (${newLog.targetTerms.join(', ')})`
    );
  }, [updateList]);

  // 瞬間作文モード: 作文履歴の個別削除＆GitHub同期
  const handleDeleteSentenceLog = useCallback((logId: string) => {
    markDeleted('sentence', logId);
    void updateList('sentence', list => list.filter(l => l.id !== logId), 'refactor(sentence): remove history record');
    showToast('作文履歴を削除しました', 'info');
  }, [updateList, showToast]);

  // 瞬間作文モード: AI抽出単語を直接単語帳に追加＆GitHub同期
  const handleAddCustomWord = useCallback(async (newWord: VocabItem) => {
    // 既に完全重複する単語が存在するか確認（多義語・同義語は許容）
    const exists = vocabList.some(v => isDuplicateVocab(v, newWord));
    if (exists) {
      showToast(`「${newWord.term}」（${newWord.meaning}）は既に単語帳に登録されています`, 'info');
      return;
    }

    const now = new Date().toISOString();
    const itemToAdd: VocabItem = {
      ...newWord,
      id: typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `word-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: now,
      updatedAt: now,
      nextReviewAt: now,
      proficiency: 0,
    };

    showToast(`「${itemToAdd.term}」を単語帳に追加しました`, 'success');

    await updateList('vocab', list => [itemToAdd, ...list], `feat(vocab): add "${itemToAdd.term}" from AI practice`);
  }, [vocabList, updateList, showToast]);

  // 日記モード: 日記の保存＆GitHub同期
  const handleSaveDiary = useCallback(async (newDiary: DiaryItem) => {
    // 同じ日付の別の日記(他の端末で書いたもの)があっても消さない。あとで保存した方を前に出す
    void updateList(
      'diary',
      list => [newDiary, ...list.filter(d => d.id !== newDiary.id)].sort((a, b) => b.date.localeCompare(a.date)),
      `feat(diary): save entry for ${newDiary.date}`
    );
  }, [updateList]);

  // 日記モード: 日記の個別削除＆GitHub同期
  const handleDeleteDiary = useCallback(async (diaryId: string) => {
    markDeleted('diary', diaryId, listsRef.current.diary.find(d => d.id === diaryId)?.updatedAt);
    void updateList('diary', list => list.filter(d => d.id !== diaryId), 'refactor(diary): delete entry');
  }, [updateList]);

  // 日記モード: おすすめ単語の個別単語帳登録
  const handleAddDiaryVocab = useCallback(async (vocab: DiarySuggestedVocab, language: Language): Promise<boolean> => {
    const candidate: Partial<VocabItem> = {
      term: vocab.term,
      meaning: vocab.meaning,
      language,
    };

    const exists = vocabList.some(v => isDuplicateVocab(v, candidate as VocabItem));
    if (exists) {
      return false;
    }

    const now = new Date().toISOString();
    const itemToAdd: VocabItem = {
      id: typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `vocab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      language,
      type: vocab.type || 'word',
      sourceText: vocab.term,
      term: vocab.term,
      meaning: vocab.meaning,
      explanation: vocab.explanation || '',
      exampleSentence: vocab.exampleSentence || '',
      exampleTranslation: vocab.exampleTranslation || '',
      proficiency: 0,
      nextReviewAt: now,
      createdAt: now,
      updatedAt: now,
    };

    await updateList('vocab', list => [itemToAdd, ...list], `feat(vocab): add "${itemToAdd.term}" from diary`);
    return true;
  }, [vocabList, updateList]);

  // 日記モード: おすすめ単語のまとめて単語帳登録
  const handleAddAllDiaryVocab = useCallback(async (vocabs: DiarySuggestedVocab[], language: Language): Promise<number> => {
    const now = new Date().toISOString();
    const itemsToAdd: VocabItem[] = [];

    for (const vocab of vocabs) {
      const candidate: Partial<VocabItem> = {
        term: vocab.term,
        meaning: vocab.meaning,
        language,
      };

      const exists = vocabList.some(v => isDuplicateVocab(v, candidate as VocabItem)) ||
        itemsToAdd.some(v => isDuplicateVocab(v, candidate as VocabItem));

      if (!exists) {
        itemsToAdd.push({
          id: typeof crypto !== 'undefined' && crypto.randomUUID
            ? crypto.randomUUID()
            : `vocab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          language,
          type: vocab.type || 'word',
          sourceText: vocab.term,
          term: vocab.term,
          meaning: vocab.meaning,
          explanation: vocab.explanation || '',
          exampleSentence: vocab.exampleSentence || '',
          exampleTranslation: vocab.exampleTranslation || '',
          proficiency: 0,
          nextReviewAt: now,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    if (itemsToAdd.length === 0) {
      return 0;
    }

    await updateList('vocab', list => [...itemsToAdd, ...list], `feat(vocab): add ${itemsToAdd.length} terms from diary`);
    return itemsToAdd.length;
  }, [vocabList, updateList]);

  const handleSaveSettings = (newSettings: AppSettings) => {
    setSettings(newSettings);
    saveStoredSettings(newSettings);
    showToast('設定を保存しました', 'success');
    if (newSettings.githubToken && newSettings.repoOwner && newSettings.repoName) {
      settingsRef.current = newSettings;
      syncWithRemote(true);
    } else {
      setSyncStatus('unconfigured');
    }
  };

  // 復習予定の単語数
  const dueCount = useMemo(() => {
    const now = Date.now();
    return vocabList.filter(item => {
      if (!item.nextReviewAt) return true;
      return new Date(item.nextReviewAt).getTime() <= now;
    }).length;
  }, [vocabList]);

  // フィルタリング ＆ ソート
  const filteredAndSortedVocab = useMemo(() => {
    const filtered = vocabList.filter(item => {
      if (filterLang !== 'all' && item.language !== filterLang) return false;
      if (filterType !== 'all' && item.type !== filterType) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchTerm = item.term.toLowerCase().includes(q);
        const matchMeaning = item.meaning.toLowerCase().includes(q);
        const matchEx = item.exampleSentence?.toLowerCase().includes(q);
        const matchExpl = item.explanation?.toLowerCase().includes(q);
        if (!matchTerm && !matchMeaning && !matchEx && !matchExpl) return false;
      }
      return true;
    });

    // ソート処理
    return filtered.sort((a, b) => {
      switch (sortOption) {
        case 'created_asc':
          return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
        case 'term_asc':
          return a.term.localeCompare(b.term, undefined, { sensitivity: 'base' });
        case 'term_desc':
          return b.term.localeCompare(a.term, undefined, { sensitivity: 'base' });
        case 'created_desc':
        default:
          return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      }
    });
  }, [vocabList, filterLang, filterType, searchQuery, sortOption]);

  // ページネーション計算
  const totalPages = Math.max(1, Math.ceil(filteredAndSortedVocab.length / PAGE_SIZE));
  const pagedVocab = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredAndSortedVocab.slice(start, start + PAGE_SIZE);
  }, [filteredAndSortedVocab, currentPage]);

  return (
    <div className="min-h-screen bg-slate-900 text-slate-100 flex flex-col font-sans w-full relative safe-bottom">
      {/* トースト通知 */}
      {toast && (
        <div
          style={{ top: 'calc(env(safe-area-inset-top, 0px) + 3.25rem)' }}
          className={`fixed left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-xl text-xs font-semibold shadow-2xl transition-all animate-in fade-in slide-in-from-top-2 duration-150 flex items-center gap-2 max-w-[90%] ${
            toast.type === 'success'
              ? 'bg-emerald-600 text-white shadow-emerald-950/80 border border-emerald-500'
              : toast.type === 'error'
              ? 'bg-rose-600 text-white shadow-rose-950/80 border border-rose-500'
              : 'bg-slate-800 text-slate-200 border border-slate-700 shadow-black'
          }`}
        >
          <span>{toast.message}</span>
        </div>
      )}

      {/* ヘッダー */}
      <Header
        currentView={currentView}
        onViewChange={setCurrentView}
        syncStatus={syncStatus}
        lastSyncedAt={lastSyncedAt}
        errorMessage={errorMessage}
        onManualSync={() => syncWithRemote(true)}
        onOpenSettings={() => setIsSettingsOpen(true)}
        totalCount={vocabList.length}
        showStudyTab={Boolean(getDesktop())}
        desktopExtras={
          getDesktop() ? (
            <Suspense fallback={null}>
              <TimerChip onClick={() => setCurrentView('study')} />
            </Suspense>
          ) : undefined
        }
      />

      {/* メインビュー */}
      <main
        className={`flex-1 w-full mx-auto flex flex-col min-h-0 pb-16 md:pb-6 ${
          currentView === 'explain' ? 'max-w-none' : 'max-w-7xl'
        }`}
      >
        {currentView === 'list' ? (
          <>
            {/* モバイル / 画面分割時 (< md: 768px): 1カラム */}
            <div className="md:hidden flex flex-col flex-1">
              <QuickAddBar
                onAdd={handleAddVocab}
                isLoading={isAdding}
                progressText={addingProgressText}
                hasApiKey={Boolean(settings.geminiApiKey)}
                onOpenSettings={() => setIsSettingsOpen(true)}
              />

              <VocabFilter
                language={filterLang}
                onLanguageChange={setFilterLang}
                type={filterType}
                onTypeChange={setFilterType}
                searchQuery={searchQuery}
                onSearchChange={setSearchQuery}
                sort={sortOption}
                onSortChange={setSortOption}
              />

              <div className="flex-1">
                <VocabList
                  items={pagedVocab}
                  totalFilteredCount={filteredAndSortedVocab.length}
                  totalDatabaseCount={vocabList.length}
                  currentPage={currentPage}
                  totalPages={totalPages}
                  pageSize={PAGE_SIZE}
                  onPageChange={setCurrentPage}
                  onEdit={setEditingItem}
                  onDelete={handleDeleteItem}
                  onOpenSettings={() => setIsSettingsOpen(true)}
                />
              </div>
            </div>

            {/* PCワイド画面時 (≥ md: 768px): 2カラム */}
            <div className="hidden md:flex flex-row items-start gap-6 p-6 flex-1 min-h-0">
              <div className="w-80 lg:w-96 shrink-0 space-y-4 sticky top-16">
                <QuickAddBar
                  onAdd={handleAddVocab}
                  isLoading={isAdding}
                  progressText={addingProgressText}
                  hasApiKey={Boolean(settings.geminiApiKey)}
                  onOpenSettings={() => setIsSettingsOpen(true)}
                />

                <VocabFilter
                  language={filterLang}
                  onLanguageChange={setFilterLang}
                  type={filterType}
                  onTypeChange={setFilterType}
                  searchQuery={searchQuery}
                  onSearchChange={setSearchQuery}
                  sort={sortOption}
                  onSortChange={setSortOption}
                />

                <div className="bg-slate-850 p-4 rounded-xl border border-slate-800 space-y-3 shadow-md">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-300">本日の学習状況</span>
                    <span className="text-[10px] text-slate-400 font-mono">Spaced Repetition</span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-center text-xs">
                    <div className="bg-slate-900/60 p-2 rounded-lg border border-slate-800/80">
                      <div className="text-[10px] text-slate-400">総登録数</div>
                      <div className="text-base font-bold text-slate-100">{vocabList.length}</div>
                    </div>
                    <div className="bg-indigo-950/40 p-2 rounded-lg border border-indigo-900/50">
                      <div className="text-[10px] text-indigo-300 flex items-center justify-center gap-1">
                        <Clock className="w-3 h-3" />
                        <span>復習待ち</span>
                      </div>
                      <div className="text-base font-bold text-indigo-300">{dueCount}</div>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <button
                      onClick={() => setCurrentView('diary')}
                      className="w-full py-2.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold flex items-center justify-center gap-2 transition-all shadow-md shadow-amber-950 cursor-pointer"
                    >
                      <Calendar className="w-4 h-4" />
                      <span>外国語日記 ＆ AI添削</span>
                    </button>

                    <button
                      onClick={() => setCurrentView('sentence')}
                      disabled={vocabList.length === 0}
                      className="w-full py-2.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold flex items-center justify-center gap-2 transition-all shadow-md shadow-violet-950 disabled:opacity-40 cursor-pointer"
                    >
                      <PenTool className="w-4 h-4" />
                      <span>瞬間作文（縛りプレイ）</span>
                    </button>

                    <button
                      onClick={() => setCurrentView('quiz')}
                      disabled={vocabList.length === 0}
                      className="w-full py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center justify-center gap-2 transition-all shadow-md shadow-indigo-950 disabled:opacity-40 cursor-pointer"
                    >
                      <BrainCircuit className="w-4 h-4" />
                      <span>フラッシュカードで復習する</span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex-1 min-w-0 bg-slate-850/40 rounded-2xl border border-slate-800/80 p-2 sm:p-4 min-h-[500px]">
                <VocabList
                  items={pagedVocab}
                  totalFilteredCount={filteredAndSortedVocab.length}
                  totalDatabaseCount={vocabList.length}
                  currentPage={currentPage}
                  totalPages={totalPages}
                  pageSize={PAGE_SIZE}
                  onPageChange={setCurrentPage}
                  onEdit={setEditingItem}
                  onDelete={handleDeleteItem}
                  onOpenSettings={() => setIsSettingsOpen(true)}
                />
              </div>
            </div>
          </>
        ) : currentView === 'sentence' ? (
          <SentenceBuilder
            vocabList={vocabList}
            apiKey={settings.geminiApiKey}
            defaultLanguage={settings.defaultLanguage}
            history={sentenceHistory}
            onExit={() => setCurrentView('list')}
            onOpenSettings={() => setIsSettingsOpen(true)}
            onPass={handleSentencePass}
            onFail={handleSentenceFail}
            onSaveExample={handleSaveSentenceExample}
            onSaveLog={handleSaveSentenceLog}
            onDeleteLog={handleDeleteSentenceLog}
            onAddCustomWord={handleAddCustomWord}
          />
        ) : currentView === 'diary' ? (
          <div className="p-3 sm:p-6 max-w-7xl mx-auto w-full">
            <DiaryView
              diaryList={diaryList}
              settings={settings}
              onSaveDiary={handleSaveDiary}
              onDeleteDiary={handleDeleteDiary}
              onAddVocabItem={handleAddDiaryVocab}
              onAddAllVocabItems={handleAddAllDiaryVocab}
              onExit={() => setCurrentView('list')}
              onOpenSettings={() => setIsSettingsOpen(true)}
              showToast={showToast}
            />
          </div>
        ) : currentView === 'explain' ? (
          <Suspense fallback={<div className="p-6 text-sm text-slate-400">解説ワークベンチを読み込み中…</div>}>
            <ExplainView />
          </Suspense>
        ) : currentView === 'teach' ? (
          <Suspense fallback={<div className="p-6 text-sm text-slate-400">質問応対練習を読み込み中…</div>}>
            <TeachingPractice />
          </Suspense>
        ) : currentView === 'study' && getDesktop() ? (
          <Suspense fallback={<div className="p-6 text-sm text-slate-400">読み込み中…</div>}>
            <StudyView dueCount={dueCount} onNavigate={setCurrentView} />
          </Suspense>
        ) : (
          <FlashcardQuiz
            vocabList={vocabList}
            onUpdateItem={handleUpdateFromQuiz}
            onExit={() => setCurrentView('list')}
          />
        )}
      </main>

      {/* スマホ専用ボトムタブバー */}
      <BottomNav
        currentView={currentView}
        onViewChange={setCurrentView}
        dueCount={dueCount}
      />

      {/* 設定モーダル */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        settings={settings}
        onSave={handleSaveSettings}
      />

      {/* 編集モーダル */}
      <VocabEditModal
        isOpen={Boolean(editingItem)}
        item={editingItem}
        onClose={() => setEditingItem(null)}
        onSave={handleSaveEdit}
      />
    </div>
  );
};

export default App;

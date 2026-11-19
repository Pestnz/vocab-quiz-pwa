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
  addDeletedItemId,
  removeDeletedItemId,
  addDeletedSentenceLogId,
  addDeletedDiaryId,
  removeDeletedDiaryId,
} from './services/storage';
import { githubSyncService } from './services/githubSync';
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

  // 非同期プッシュ中フラグ（自動フェッチとの競合・上書き防止用）
  const isPushingRef = useRef(false);
  // 直近のデータ変更タイムスタンプ（confirm直後のfocusイベント等による誤同期防止用）
  const lastMutationTimeRef = useRef(0);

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

  const syncWithRemote = useCallback(async (currentSettings: AppSettings, showNotification = false) => {
    if (!currentSettings.githubToken || !currentSettings.repoOwner || !currentSettings.repoName) {
      setSyncStatus('unconfigured');
      return;
    }

    try {
      setSyncStatus('syncing');
      setErrorMessage(undefined);
      const res = await githubSyncService.fetchVocab(currentSettings);

      setVocabList(prevLocal => {
        const merged = githubSyncService.mergeVocabDatabases(prevLocal, res.data);
        setCachedVocab(merged, res.sha || undefined);
        return merged;
      });

      // 作文履歴の取得とマージ
      try {
        const historyRes = await githubSyncService.fetchSentenceHistory(currentSettings);
        setSentenceHistory(prevLocal => {
          const merged = githubSyncService.mergeSentenceHistory(prevLocal, historyRes.data);
          setCachedSentenceHistory(merged, historyRes.sha || undefined);
          return merged;
        });
      } catch (hErr) {
        console.warn('Sentence history fetch warning (file might be newly created)', hErr);
      }

      // 日記データの取得とマージ
      try {
        const diaryRes = await githubSyncService.fetchDiary(currentSettings);
        setDiaryList(prevLocal => {
          const merged = githubSyncService.mergeDiary(prevLocal, diaryRes.data);
          setCachedDiary(merged, diaryRes.sha || undefined);
          return merged;
        });
      } catch (dErr) {
        console.warn('Diary fetch warning (file might be newly created)', dErr);
      }

      setSyncStatus('synced');
      setLastSyncedAt(new Date().toISOString());
      if (showNotification) {
        showToast('GitHubから最新データを取得しました', 'success');
      }
    } catch (e: unknown) {
      const err = e as Error;
      console.error('Sync failed', err);
      setSyncStatus('error');
      setErrorMessage(err.message);
      if (showNotification) {
        showToast(`同期エラー: ${err.message}`, 'error');
      }
    }
  }, [showToast]);

  useEffect(() => {
    syncWithRemote(settings, false);
  }, [syncWithRemote, settings]);

  useEffect(() => {
    const handleFocus = () => {
      // 直近のデータ変更操作（削除・更新）から3.5秒以内、または保存通信中は自動同期をスキップして競合を防ぐ
      if (Date.now() - lastMutationTimeRef.current < 3500 || isPushingRef.current) {
        return;
      }
      if (settings.githubToken && settings.repoOwner && settings.repoName) {
        syncWithRemote(settings, false);
      }
    };

    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [settings, syncWithRemote]);

  const pushToRemote = useCallback(async (
    updatedList: VocabDatabase,
    commitMessage: string
  ) => {
    if (!settings.githubToken || !settings.repoOwner || !settings.repoName) {
      setSyncStatus('unconfigured');
      return;
    }

    isPushingRef.current = true;
    lastMutationTimeRef.current = Date.now();

    try {
      setSyncStatus('syncing');
      const res = await githubSyncService.pushVocab(updatedList, settings, commitMessage);
      setSyncStatus('synced');
      setLastSyncedAt(new Date().toISOString());
      setErrorMessage(undefined);
      setCachedVocab(updatedList, res.sha);
    } catch (e: unknown) {
      const err = e as Error;
      console.error('Push failed', err);
      setSyncStatus('error');
      setErrorMessage(err.message);
      showToast(`GitHub保存エラー: ${err.message}`, 'error');
    } finally {
      isPushingRef.current = false;
    }
  }, [settings, showToast]);

  // 作文履歴のGitHubプッシュ
  const pushSentenceHistoryToRemote = useCallback(async (
    updatedHistory: SentencePracticeLog[],
    commitMessage: string
  ) => {
    if (!settings.githubToken || !settings.repoOwner || !settings.repoName) {
      return;
    }

    isPushingRef.current = true;
    lastMutationTimeRef.current = Date.now();

    try {
      const res = await githubSyncService.pushSentenceHistory(updatedHistory, settings, commitMessage);
      setCachedSentenceHistory(updatedHistory, res.sha);
    } catch (e: unknown) {
      const err = e as Error;
      console.error('Push sentence history failed', err);
      showToast(`作文履歴のGitHub同期エラー: ${err.message}`, 'error');
    } finally {
      isPushingRef.current = false;
    }
  }, [settings, showToast]);

  // 日記データのGitHubプッシュ
  const pushDiaryToRemote = useCallback(async (
    updatedDiary: DiaryItem[],
    commitMessage: string
  ) => {
    if (!settings.githubToken || !settings.repoOwner || !settings.repoName) {
      return;
    }

    isPushingRef.current = true;
    lastMutationTimeRef.current = Date.now();

    try {
      const res = await githubSyncService.pushDiary(updatedDiary, settings, commitMessage);
      setCachedDiary(updatedDiary, res.sha);
    } catch (e: unknown) {
      const err = e as Error;
      console.error('Push diary failed', err);
      showToast(`日記のGitHub同期エラー: ${err.message}`, 'error');
    } finally {
      isPushingRef.current = false;
    }
  }, [settings, showToast]);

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

      uniqueNewItems.forEach(item => removeDeletedItemId(item.id));
      const nextList = [...uniqueNewItems, ...vocabList];
      setVocabList(nextList);
      setCachedVocab(nextList);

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

      await pushToRemote(nextList, commitMsg);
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
    lastMutationTimeRef.current = Date.now();
    const nextList = vocabList.map(item => (item.id === updatedItem.id ? updatedItem : item));
    setVocabList(nextList);
    setCachedVocab(nextList);
    showToast(`「${updatedItem.term}」を更新しました`, 'success');
    pushToRemote(nextList, `fix(vocab): update "${updatedItem.term}"`);
  };

  const handleDeleteItem = (id: string) => {
    lastMutationTimeRef.current = Date.now();
    addDeletedItemId(id);
    const target = vocabList.find(i => i.id === id);
    const nextList = vocabList.filter(item => item.id !== id);
    setVocabList(nextList);
    setCachedVocab(nextList);
    showToast(`「${target?.term || '単語'}」を削除しました`, 'info');
    pushToRemote(nextList, `refactor(vocab): remove "${target?.term || id}"`);
  };

  const handleUpdateFromQuiz = useCallback((updatedItem: VocabItem) => {
    setVocabList(prev => {
      const nextList = prev.map(item => (item.id === updatedItem.id ? updatedItem : item));
      setCachedVocab(nextList);
      pushToRemote(nextList, `sync: review "${updatedItem.term}" (level ${updatedItem.proficiency})`);
      return nextList;
    });
  }, [pushToRemote]);

  // 瞬間作文モード: 合格時の処理（習熟度+1、間隔反復で次次回日設定、リモート同期）
  const handleSentencePass = useCallback((items: VocabItem[]) => {
    const itemIds = new Set(items.map(i => i.id));
    const now = new Date();
    const intervals = [0, 1, 3, 7, 14, 30];

    setVocabList(prev => {
      const nextList = prev.map(item => {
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
      });

      setCachedVocab(nextList);
      pushToRemote(nextList, `sync(sentence): pass challenge for ${items.map(i => i.term).join(', ')}`);
      return nextList;
    });

    showToast(`合格！${items.length}語の習熟度を上げました`, 'success');
  }, [pushToRemote, showToast]);

  // 瞬間作文モード: 不合格時の処理（復習予定日を即座にリセット、リモート同期）
  const handleSentenceFail = useCallback((items: VocabItem[]) => {
    const itemIds = new Set(items.map(i => i.id));
    const now = new Date().toISOString();

    setVocabList(prev => {
      const nextList = prev.map(item => {
        if (!itemIds.has(item.id)) return item;
        return {
          ...item,
          nextReviewAt: now,
          updatedAt: now,
        };
      });

      setCachedVocab(nextList);
      pushToRemote(nextList, `sync(sentence): retry challenge for ${items.map(i => i.term).join(', ')}`);
      return nextList;
    });
  }, [pushToRemote]);

  // 瞬間作文モード: 添削文を単語帳の例文として上書き保存
  const handleSaveSentenceExample = useCallback((wordId: string, newSentence: string, newTranslation?: string) => {
    const now = new Date().toISOString();
    let targetTerm = '';

    setVocabList(prev => {
      const nextList = prev.map(item => {
        if (item.id !== wordId) return item;
        targetTerm = item.term;
        return {
          ...item,
          exampleSentence: newSentence,
          exampleTranslation: newTranslation || item.exampleTranslation,
          updatedAt: now,
        };
      });

      setCachedVocab(nextList);
      pushToRemote(nextList, `fix(vocab): update example for "${targetTerm || wordId}"`);
      return nextList;
    });

    showToast(`「${targetTerm}」の例文を更新しました`, 'success');
  }, [pushToRemote, showToast]);

  // 瞬間作文モード: 作文履歴の追加＆GitHub同期
  const handleSaveSentenceLog = useCallback((newLog: SentencePracticeLog) => {
    setSentenceHistory(prev => {
      const nextHistory = [newLog, ...prev.filter(l => l.id !== newLog.id)];
      setCachedSentenceHistory(nextHistory);
      pushSentenceHistoryToRemote(
        nextHistory,
        `feat(sentence): record practice (${newLog.targetTerms.join(', ')})`
      );
      return nextHistory;
    });
  }, [pushSentenceHistoryToRemote]);

  // 瞬間作文モード: 作文履歴の個別削除＆GitHub同期
  const handleDeleteSentenceLog = useCallback((logId: string) => {
    lastMutationTimeRef.current = Date.now();
    addDeletedSentenceLogId(logId);
    setSentenceHistory(prev => {
      const nextHistory = prev.filter(l => l.id !== logId);
      setCachedSentenceHistory(nextHistory);
      pushSentenceHistoryToRemote(nextHistory, 'refactor(sentence): remove history record');
      return nextHistory;
    });
    showToast('作文履歴を削除しました', 'info');
  }, [pushSentenceHistoryToRemote, showToast]);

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

    removeDeletedItemId(itemToAdd.id);
    const nextList = [itemToAdd, ...vocabList];
    setVocabList(nextList);
    setCachedVocab(nextList);
    showToast(`「${itemToAdd.term}」を単語帳に追加しました`, 'success');

    await pushToRemote(nextList, `feat(vocab): add "${itemToAdd.term}" from AI practice`);
  }, [vocabList, pushToRemote, showToast]);

  // 日記モード: 日記の保存＆GitHub同期
  const handleSaveDiary = useCallback(async (newDiary: DiaryItem) => {
    removeDeletedDiaryId(newDiary.id);
    setDiaryList(prev => {
      const nextList = [
        newDiary,
        ...prev.filter(d => d.id !== newDiary.id && d.date !== newDiary.date),
      ].sort((a, b) => b.date.localeCompare(a.date));
      setCachedDiary(nextList);
      pushDiaryToRemote(nextList, `feat(diary): save entry for ${newDiary.date}`);
      return nextList;
    });
  }, [pushDiaryToRemote]);

  // 日記モード: 日記の個別削除＆GitHub同期
  const handleDeleteDiary = useCallback(async (diaryId: string) => {
    lastMutationTimeRef.current = Date.now();
    addDeletedDiaryId(diaryId);
    setDiaryList(prev => {
      const nextList = prev.filter(d => d.id !== diaryId);
      setCachedDiary(nextList);
      pushDiaryToRemote(nextList, 'refactor(diary): delete entry');
      return nextList;
    });
  }, [pushDiaryToRemote]);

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

    removeDeletedItemId(itemToAdd.id);
    const nextList = [itemToAdd, ...vocabList];
    setVocabList(nextList);
    setCachedVocab(nextList);
    await pushToRemote(nextList, `feat(vocab): add "${itemToAdd.term}" from diary`);
    return true;
  }, [vocabList, pushToRemote]);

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

    for (const item of itemsToAdd) {
      removeDeletedItemId(item.id);
    }

    const nextList = [...itemsToAdd, ...vocabList];
    setVocabList(nextList);
    setCachedVocab(nextList);
    await pushToRemote(nextList, `feat(vocab): add ${itemsToAdd.length} terms from diary`);
    return itemsToAdd.length;
  }, [vocabList, pushToRemote]);

  const handleSaveSettings = (newSettings: AppSettings) => {
    setSettings(newSettings);
    saveStoredSettings(newSettings);
    showToast('設定を保存しました', 'success');
    if (newSettings.githubToken && newSettings.repoOwner && newSettings.repoName) {
      syncWithRemote(newSettings, true);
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
        onManualSync={() => syncWithRemote(settings, true)}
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

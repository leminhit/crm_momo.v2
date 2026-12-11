import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { addDays, differenceInCalendarDays, format, parseISO, subDays } from 'date-fns';
import { vi } from 'date-fns/locale';
import {
  ArrowRight,
  Calendar,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Edit3,
  FileText,
  Forward,
  GripVertical,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { ConfirmModal } from '../components/ConfirmModal';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Skeleton } from '../components/ui/skeleton';
import { Textarea } from '../components/ui/textarea';
import { useCrm } from '../contexts/CrmContext';
import {
  carryOverTodosToDate,
  createTodoItem,
  deleteTodoItem,
  reorderTodoItems,
  toggleTodoCompleted,
  updateTodoItem,
} from '../lib/crm-service';
import { formatDateShort, getTodayDateString } from '../lib/payroll';
import { CRM_LIMITS, todoFormSchema } from '../lib/validators';
import type { TodoItemRecord } from '../types/crm';

type TodoViewMode = 'daily' | 'all';
type AllStatusFilter = 'all' | 'pending' | 'completed';

function formatVietnameseWeekday(dateStr: string): string {
  const parsed = parseISO(dateStr);
  if (Number.isNaN(parsed.getTime())) return '';
  const raw = format(parsed, 'EEEE', { locale: vi });
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function getRelativeDayLabel(dateStr: string, todayStr: string): string {
  const target = parseISO(dateStr);
  const today = parseISO(todayStr);
  if (Number.isNaN(target.getTime()) || Number.isNaN(today.getTime())) return '';
  const diff = differenceInCalendarDays(target, today);
  if (diff === 0) return 'Hôm nay';
  if (diff === -1) return 'Hôm qua';
  if (diff === 1) return 'Ngày mai';
  if (diff < 0) return `${Math.abs(diff)} ngày trước`;
  return `${diff} ngày tới`;
}

function formatDayShort(dateStr: string): string {
  const parsed = parseISO(dateStr);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return format(parsed, 'dd/MM');
}

function formatCompletedTime(isoStr: string): string {
  if (!isoStr) return '';
  const parsed = new Date(isoStr);
  if (Number.isNaN(parsed.getTime())) return '';
  return format(parsed, 'HH:mm');
}

export function TodosPage() {
  const { workspace, todos, loadingData, ensureWorkspaceReady } = useCrm();

  const [todayStr, setTodayStr] = useState<string>(() => getTodayDateString());
  const [viewMode, setViewMode] = useState<TodoViewMode>('daily');
  const [selectedDate, setSelectedDate] = useState<string>(() => getTodayDateString());

  // Quick-add form state
  const [newTitle, setNewTitle] = useState('');
  const [newNote, setNewNote] = useState('');
  const [showAddNote, setShowAddNote] = useState(false);
  const [creating, setCreating] = useState(false);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editDate, setEditDate] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Per-item busy & delete confirm state
  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});
  const [carryingOver, setCarryingOver] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<TodoItemRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Collapsible "Đã xong" sections keyed by date (defaults to collapsed)
  const [expandedDoneByDate, setExpandedDoneByDate] = useState<Record<string, boolean>>({});

  // "Tất cả" mode search & status filter
  const [searchQuery, setSearchQuery] = useState('');
  const [allFilter, setAllFilter] = useState<AllStatusFilter>('all');

  // Drag-to-reorder state (pointer + keyboard)
  const [draggingState, setDraggingState] = useState<{
    id: string;
    scopeKey: string;
    orderedIds: string[];
    initialIds: string[];
  } | null>(null);
  const [pendingOrderByScope, setPendingOrderByScope] = useState<
    Record<string, string[]>
  >({});
  const draggingRef = useRef<{
    id: string;
    scopeKey: string;
    orderedIds: string[];
    initialIds: string[];
  } | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const todosRef = useRef<TodoItemRecord[]>(todos);
  todosRef.current = todos;

  // Auto-rollover when passing midnight or returning to the browser tab on a new day
  useEffect(() => {
    const syncToday = () => {
      const current = getTodayDateString();
      setTodayStr((prevToday) => {
        if (prevToday === current) return prevToday;
        setSelectedDate((prevSelected) =>
          prevSelected === prevToday ? current : prevSelected
        );
        return current;
      });
    };

    const intervalId = setInterval(syncToday, 60_000);
    window.addEventListener('focus', syncToday);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') syncToday();
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      clearInterval(intervalId);
      window.removeEventListener('focus', syncToday);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  const yesterdayStr = useMemo(
    () => format(subDays(parseISO(todayStr), 1), 'yyyy-MM-dd'),
    [todayStr]
  );

  // Todos for selectedDate in daily mode
  const dailyBuckets = useMemo(() => {
    const dayItems = todos.filter((t) => t.taskDate === selectedDate);
    const active = dayItems.filter((t) => !t.completed && !t.movedToDate);
    const moved = dayItems.filter((t) => !t.completed && Boolean(t.movedToDate));
    const completed = dayItems.filter((t) => t.completed);
    return { active, moved, completed, total: dayItems.length };
  }, [todos, selectedDate]);

  // Pending items from yesterday & older days (for carry-over prompt)
  const yesterdayPending = useMemo(
    () =>
      todos.filter(
        (t) => t.taskDate === yesterdayStr && !t.completed && !t.movedToDate
      ),
    [todos, yesterdayStr]
  );

  const olderPendingCount = useMemo(
    () =>
      todos.filter(
        (t) =>
          t.taskDate < yesterdayStr && !t.completed && !t.movedToDate
      ).length,
    [todos, yesterdayStr]
  );

  const totalPendingAllDays = useMemo(
    () => todos.filter((t) => !t.completed && !t.movedToDate).length,
    [todos]
  );

  // Quick-flip date strip: always includes Today, Yesterday, SelectedDate + recent noted dates
  const quickFlipDates = useMemo(() => {
    const dateSet = new Set<string>([todayStr, yesterdayStr, selectedDate]);
    for (const t of todos) {
      if (t.taskDate) dateSet.add(t.taskDate);
    }
    const sorted = Array.from(dateSet).sort((a, b) => b.localeCompare(a));
    return sorted.slice(0, 16).map((date) => {
      const items = todos.filter((t) => t.taskDate === date);
      const pendingCount = items.filter((t) => !t.completed && !t.movedToDate).length;
      const doneCount = items.filter((t) => t.completed).length;
      return {
        date,
        pendingCount,
        doneCount,
        totalCount: items.length,
      };
    });
  }, [todos, todayStr, yesterdayStr, selectedDate]);

  // Grouped view for "Tất cả" mode
  const allGroupedByDate = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = todos.filter((t) => {
      if (allFilter === 'pending') {
        if (t.completed || Boolean(t.movedToDate)) return false;
      } else if (allFilter === 'completed') {
        if (!t.completed) return false;
      }
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.note.toLowerCase().includes(q) ||
        formatDateShort(t.taskDate).includes(q)
      );
    });

    const map = new Map<
      string,
      {
        date: string;
        active: TodoItemRecord[];
        moved: TodoItemRecord[];
        completed: TodoItemRecord[];
      }
    >();

    for (const item of filtered) {
      let group = map.get(item.taskDate);
      if (!group) {
        group = {
          date: item.taskDate,
          active: [],
          moved: [],
          completed: [],
        };
        map.set(item.taskDate, group);
      }
      if (item.completed) {
        group.completed.push(item);
      } else if (item.movedToDate) {
        group.moved.push(item);
      } else {
        group.active.push(item);
      }
    }

    return Array.from(map.values()).sort((a, b) => b.date.localeCompare(a.date));
  }, [todos, searchQuery, allFilter]);

  const handleFlipDate = (offsetDays: number) => {
    const parsed = parseISO(selectedDate);
    const base = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
    const nextDate = format(addDays(base, offsetDays), 'yyyy-MM-dd');
    setSelectedDate(nextDate);
    setEditingId(null);
  };

  const handleSelectDate = (dateStr: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;
    setSelectedDate(dateStr);
    setEditingId(null);
  };

  const handleJumpToDatePage = (dateStr: string) => {
    setSelectedDate(dateStr);
    setViewMode('daily');
    setEditingId(null);
  };

  const handleAddTodo = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = todoFormSchema.safeParse({
      title: newTitle,
      note: newNote,
      taskDate: selectedDate,
    });
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message || 'Dữ liệu chưa hợp lệ');
      return;
    }

    setCreating(true);
    try {
      const ready = await ensureWorkspaceReady();
      const wsId = workspace?.id || ready.workspaceId;
      await createTodoItem(wsId, ready.uid, parsed.data);
      setNewTitle('');
      setNewNote('');
      setShowAddNote(false);
    } catch {
      toast.error('Không thể thêm việc cần làm.');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleDone = async (item: TodoItemRecord) => {
    if (togglingIds[item.id]) return;
    setTogglingIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      const ready = await ensureWorkspaceReady();
      const wsId = workspace?.id || ready.workspaceId;
      await toggleTodoCompleted(wsId, item.id, !item.completed);
    } catch {
      toast.error('Không thể cập nhật trạng thái công việc.');
    } finally {
      setTogglingIds((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  };

  const handleStartEdit = (item: TodoItemRecord) => {
    setEditingId(item.id);
    setEditTitle(item.title);
    setEditNote(item.note);
    setEditDate(item.taskDate);
  };

  const handleCancelEdit = () => {
    setEditingId(null);
  };

  const handleSaveEdit = async (e: React.FormEvent, item: TodoItemRecord) => {
    e.preventDefault();
    const parsed = todoFormSchema.safeParse({
      title: editTitle,
      note: editNote,
      taskDate: editDate || item.taskDate,
    });
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message || 'Dữ liệu chưa hợp lệ');
      return;
    }

    setSavingEdit(true);
    try {
      const ready = await ensureWorkspaceReady();
      const wsId = workspace?.id || ready.workspaceId;
      await updateTodoItem(wsId, item.id, parsed.data);
      setEditingId(null);
      toast.success('Đã cập nhật công việc');
    } catch {
      toast.error('Không thể lưu thay đổi.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleCarryOverYesterday = async () => {
    if (yesterdayPending.length === 0 || carryingOver) return;
    setCarryingOver(true);
    try {
      const ready = await ensureWorkspaceReady();
      const wsId = workspace?.id || ready.workspaceId;
      const movedCount = await carryOverTodosToDate(
        wsId,
        ready.uid,
        yesterdayPending,
        todayStr
      );
      if (movedCount > 0) {
        toast.success(`Đã chuyển ${movedCount} việc chưa xong sang hôm nay`);
      }
    } catch {
      toast.error('Không thể chuyển việc sang hôm nay.');
    } finally {
      setCarryingOver(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const ready = await ensureWorkspaceReady();
      const wsId = workspace?.id || ready.workspaceId;
      await deleteTodoItem(wsId, deleteTarget.id);
      setDeleteTarget(null);
      toast.success('Đã xóa công việc');
    } catch {
      toast.error('Không thể xóa công việc.');
    } finally {
      setDeleting(false);
    }
  };

  const toggleDoneSection = (dateKey: string) => {
    setExpandedDoneByDate((prev) => ({
      ...prev,
      [dateKey]: !prev[dateKey],
    }));
  };

  const commitReorderedIds = useCallback(
    async (scopeKey: string, orderedIds: string[]) => {
      const lookup = new Map(todosRef.current.map((t) => [t.id, t]));
      const orderedRecords = orderedIds
        .map((id) => lookup.get(id))
        .filter((t): t is TodoItemRecord => Boolean(t));
      if (orderedRecords.length < 2) return;

      setPendingOrderByScope((prev) => ({
        ...prev,
        [scopeKey]: orderedIds,
      }));
      try {
        const ready = await ensureWorkspaceReady();
        const wsId = workspace?.id || ready.workspaceId;
        await reorderTodoItems(wsId, orderedRecords);
      } catch {
        toast.error('Không thể lưu thứ tự mới.');
      } finally {
        setPendingOrderByScope((prev) => {
          const next = { ...prev };
          delete next[scopeKey];
          return next;
        });
      }
    },
    [ensureWorkspaceReady, workspace]
  );

  const applyOrderOverride = useCallback(
    (list: TodoItemRecord[], scopeKey: string): TodoItemRecord[] => {
      const overrideIds =
        draggingState?.scopeKey === scopeKey
          ? draggingState.orderedIds
          : pendingOrderByScope[scopeKey];
      if (!overrideIds || overrideIds.length === 0) return list;

      const byId = new Map(list.map((t) => [t.id, t]));
      const ordered: TodoItemRecord[] = [];
      for (const id of overrideIds) {
        const match = byId.get(id);
        if (match) {
          ordered.push(match);
          byId.delete(id);
        }
      }
      for (const leftover of byId.values()) {
        ordered.push(leftover);
      }
      return ordered;
    },
    [draggingState, pendingOrderByScope]
  );

  const handleGripPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    item: TodoItemRecord,
    scopeKey: string,
    currentList: TodoItemRecord[]
  ) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const initialIds = currentList.map((t) => t.id);
    if (initialIds.length < 2) return;

    e.preventDefault();
    const initialDrag = {
      id: item.id,
      scopeKey,
      orderedIds: initialIds,
      initialIds,
    };
    draggingRef.current = initialDrag;
    setDraggingState(initialDrag);
    document.body.style.userSelect = 'none';

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const current = draggingRef.current;
      if (!current) return;

      const currentIndex = current.orderedIds.indexOf(current.id);
      if (currentIndex === -1) return;

      let targetIndex = currentIndex;
      if (currentIndex > 0) {
        const aboveId = current.orderedIds[currentIndex - 1];
        const aboveEl = rowRefs.current.get(`${current.scopeKey}:${aboveId}`);
        if (aboveEl) {
          const rect = aboveEl.getBoundingClientRect();
          if (moveEvent.clientY < rect.top + rect.height * 0.45) {
            targetIndex = currentIndex - 1;
          }
        }
      }
      if (targetIndex === currentIndex && currentIndex < current.orderedIds.length - 1) {
        const belowId = current.orderedIds[currentIndex + 1];
        const belowEl = rowRefs.current.get(`${current.scopeKey}:${belowId}`);
        if (belowEl) {
          const rect = belowEl.getBoundingClientRect();
          if (moveEvent.clientY > rect.top + rect.height * 0.55) {
            targetIndex = currentIndex + 1;
          }
        }
      }

      if (targetIndex !== currentIndex) {
        const nextIds = [...current.orderedIds];
        const [moved] = nextIds.splice(currentIndex, 1);
        nextIds.splice(targetIndex, 0, moved);
        const updated = { ...current, orderedIds: nextIds };
        draggingRef.current = updated;
        setDraggingState(updated);
      }
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      document.body.style.userSelect = '';
    };

    const handlePointerUp = () => {
      cleanup();
      const finished = draggingRef.current;
      draggingRef.current = null;
      setDraggingState(null);
      if (!finished) return;

      const changed = finished.orderedIds.some(
        (id, idx) => id !== finished.initialIds[idx]
      );
      if (changed) {
        void commitReorderedIds(finished.scopeKey, finished.orderedIds);
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
  };

  const handleGripKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    item: TodoItemRecord,
    scopeKey: string,
    currentList: TodoItemRecord[]
  ) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const ids = currentList.map((t) => t.id);
    const idx = ids.indexOf(item.id);
    if (idx === -1) return;
    const targetIdx = e.key === 'ArrowUp' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= ids.length) return;

    e.preventDefault();
    const nextIds = [...ids];
    const [moved] = nextIds.splice(idx, 1);
    nextIds.splice(targetIdx, 0, moved);
    void commitReorderedIds(scopeKey, nextIds);
  };

  useEffect(() => {
    return () => {
      document.body.style.userSelect = '';
    };
  }, []);

  const renderTodoRow = (
    item: TodoItemRecord,
    reorderCtx?: { scopeKey: string; list: TodoItemRecord[] }
  ) => {
    const isEditing = editingId === item.id;
    const isBusy = Boolean(togglingIds[item.id]);
    const isMoved = Boolean(item.movedToDate) && !item.completed;
    const canReorder = Boolean(reorderCtx && reorderCtx.list.length > 1 && !item.completed && !isMoved);
    const isDraggingThis =
      draggingState?.id === item.id &&
      draggingState?.scopeKey === reorderCtx?.scopeKey;
    const isAnyDraggingInScope =
      Boolean(reorderCtx && draggingState?.scopeKey === reorderCtx.scopeKey);
    const rowRefKey = reorderCtx ? `${reorderCtx.scopeKey}:${item.id}` : item.id;

    if (isEditing) {
      return (
        <form
          key={item.id}
          onSubmit={(e) => handleSaveEdit(e, item)}
          className="px-4 sm:px-5 py-3.5 bg-muted/25 space-y-2.5"
        >
          <Input
            value={editTitle}
            onChange={(e) => setEditTitle(e.target.value)}
            maxLength={CRM_LIMITS.TODO_TITLE_MAX}
            placeholder="Nội dung công việc..."
            autoFocus
          />
          <Textarea
            value={editNote}
            onChange={(e) => setEditNote(e.target.value)}
            maxLength={CRM_LIMITS.TODO_NOTE_MAX}
            rows={2}
            placeholder="Ghi chú chi tiết (tùy chọn)..."
          />
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-2">
              <label
                htmlFor={`edit-date-${item.id}`}
                className="text-xs text-muted-foreground whitespace-nowrap"
              >
                Ngày:
              </label>
              <Input
                id={`edit-date-${item.id}`}
                type="date"
                value={editDate}
                onChange={(e) => setEditDate(e.target.value)}
                className="w-auto h-9 text-xs font-mono"
              />
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleCancelEdit}
                disabled={savingEdit}
              >
                Hủy
              </Button>
              <Button type="submit" size="sm" disabled={savingEdit}>
                {savingEdit ? 'Đang lưu...' : 'Lưu'}
              </Button>
            </div>
          </div>
        </form>
      );
    }

    return (
      <div
        key={item.id}
        ref={(el) => {
          if (el) rowRefs.current.set(rowRefKey, el);
          else rowRefs.current.delete(rowRefKey);
        }}
        className={`group flex items-start gap-2 sm:gap-2.5 px-2.5 sm:px-4 py-3 transition-colors ${
          isDraggingThis
            ? 'relative z-10 bg-card shadow-md ring-1 ring-primary/40'
            : isAnyDraggingInScope
              ? 'opacity-80'
              : 'hover:bg-muted/25'
        }`}
      >
        {canReorder && reorderCtx && (
          <button
            type="button"
            onPointerDown={(e) =>
              handleGripPointerDown(e, item, reorderCtx.scopeKey, reorderCtx.list)
            }
            onKeyDown={(e) =>
              handleGripKeyDown(e, item, reorderCtx.scopeKey, reorderCtx.list)
            }
            title="Kéo để sắp xếp thứ tự"
            aria-label={`Kéo để sắp xếp thứ tự: ${item.title}`}
            className={`flex h-11 w-7 sm:h-9 sm:w-6 shrink-0 items-center justify-center rounded-md touch-none transition-opacity cursor-grab active:cursor-grabbing ${
              isDraggingThis
                ? 'opacity-100 text-primary bg-primary/10'
                : 'opacity-45 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 text-muted-foreground hover:text-foreground hover:bg-muted'
            }`}
          >
            <GripVertical className="h-4 w-4" />
          </button>
        )}

        <button
          type="button"
          onClick={() => handleToggleDone(item)}
          disabled={isBusy}
          aria-label={
            item.completed
              ? `Đánh dấu chưa xong: ${item.title}`
              : `Đánh dấu đã xong: ${item.title}`
          }
          className={`flex h-11 w-11 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-lg hover:bg-muted transition-colors cursor-pointer ${
            canReorder ? '' : '-ml-1 sm:ml-0'
          }`}
        >
          <span
            className={`flex h-5 w-5 items-center justify-center rounded-md border transition-colors ${
              item.completed
                ? 'border-emerald-600 bg-emerald-600 text-white dark:border-emerald-500 dark:bg-emerald-500'
                : isMoved
                  ? 'border-border bg-muted text-muted-foreground'
                  : 'border-input bg-background group-hover:border-primary'
            }`}
          >
            {item.completed ? (
              <Check className="h-3.5 w-3.5 stroke-[2.5]" />
            ) : isMoved ? (
              <Forward className="h-3 w-3" />
            ) : null}
          </span>
        </button>

        <div className="min-w-0 flex-1 pt-2 sm:pt-1.5">
          <p
            className={`text-sm leading-snug break-words ${
              item.completed || isMoved
                ? 'line-through text-muted-foreground'
                : 'text-foreground font-medium'
            }`}
          >
            {item.title}
          </p>
          {item.note && (
            <p
              className={`mt-1 text-xs whitespace-pre-wrap break-words leading-relaxed ${
                item.completed || isMoved
                  ? 'text-muted-foreground/75'
                  : 'text-muted-foreground'
              }`}
            >
              {item.note}
            </p>
          )}
          {(isMoved || (item.completed && item.completedAt)) && (
            <p className="mt-1 text-[11px] text-muted-foreground font-mono tabular-nums">
              {isMoved && item.movedToDate
                ? `Đã chuyển sang ${formatDayShort(item.movedToDate)}`
                : ''}
              {item.completed && item.completedAt
                ? `Xong lúc ${formatCompletedTime(item.completedAt)}`
                : ''}
            </p>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0 pt-0.5">
          {item.completed ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => handleToggleDone(item)}
              disabled={isBusy}
              title="Đưa lại lên danh sách chưa xong"
              aria-label="Hoàn tác"
              className="h-10 w-10 sm:h-8 sm:w-8 text-muted-foreground hover:text-foreground"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </Button>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => handleStartEdit(item)}
              title="Sửa công việc"
              aria-label="Sửa công việc"
              className="h-10 w-10 sm:h-8 sm:w-8 text-muted-foreground hover:text-foreground"
            >
              <Edit3 className="h-3.5 w-3.5" />
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => setDeleteTarget(item)}
            title="Xóa công việc"
            aria-label="Xóa công việc"
            className="h-10 w-10 sm:h-8 sm:w-8 text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    );
  };

  if (loadingData) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-11 w-full rounded-xl" />
        <Skeleton className="h-32 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  }

  const parsedSelected = parseISO(selectedDate);
  const dayNumber = Number.isNaN(parsedSelected.getTime())
    ? '--'
    : format(parsedSelected, 'dd');
  const monthYearLabel = Number.isNaN(parsedSelected.getTime())
    ? ''
    : format(parsedSelected, 'MM/yyyy');
  const weekdayLabel = formatVietnameseWeekday(selectedDate);
  const relativeLabel = getRelativeDayLabel(selectedDate, todayStr);
  const isSelectedToday = selectedDate === todayStr;
  const isDailyDoneExpanded = Boolean(expandedDoneByDate[selectedDate]);

  return (
    <div className="space-y-4">
      {/* Top Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Chế độ xem việc cần làm"
          className="inline-flex items-center rounded-xl border border-border bg-card p-1 gap-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'daily'}
            onClick={() => {
              setViewMode('daily');
              setSelectedDate(todayStr);
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer min-h-[36px] ${
              viewMode === 'daily'
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            }`}
          >
            <Calendar className="h-3.5 w-3.5 shrink-0" />
            <span>Theo ngày</span>
            {isSelectedToday && viewMode === 'daily' && (
              <span className="font-mono text-[11px] opacity-90">
                · Hôm nay
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'all'}
            onClick={() => setViewMode('all')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer min-h-[36px] ${
              viewMode === 'all'
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            }`}
          >
            <CheckSquare className="h-3.5 w-3.5 shrink-0" />
            <span>Tất cả</span>
            <span className="font-mono text-[11px] tabular-nums opacity-85">
              {totalPendingAllDays}
            </span>
          </button>
        </div>

        <p className="text-xs text-muted-foreground">
          Tự làm mới theo ngày · Lật lại ngày cũ bất kỳ lúc nào
        </p>
      </div>

      {viewMode === 'daily' ? (
        <>
          {/* Flip-Page Calendar Header */}
          <section className="rounded-xl border border-border bg-card overflow-hidden">
            <div className="p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
              {/* Calendar Leaf Date Display */}
              <div className="flex items-center gap-3.5">
                <div className="flex flex-col items-center justify-center w-14 h-14 shrink-0 rounded-xl border border-border bg-muted/40">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-primary leading-none">
                    Th{monthYearLabel.slice(0, 2)}
                  </span>
                  <span className="text-2xl font-bold font-mono tabular-nums text-foreground leading-tight mt-0.5">
                    {dayNumber}
                  </span>
                </div>

                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <h2 className="text-base sm:text-lg font-semibold tracking-tight text-foreground">
                      {weekdayLabel}, {formatDateShort(selectedDate)}
                    </h2>
                    {relativeLabel && (
                      <span
                        className={`text-xs font-medium ${
                          isSelectedToday ? 'text-primary' : 'text-muted-foreground'
                        }`}
                      >
                        · {relativeLabel}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground font-mono tabular-nums">
                    {dailyBuckets.active.length} chưa xong · {dailyBuckets.completed.length} đã xong
                    {dailyBuckets.moved.length > 0
                      ? ` · ${dailyBuckets.moved.length} đã chuyển`
                      : ''}
                  </p>
                </div>
              </div>

              {/* Flip Controls */}
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleFlipDate(-1)}
                  className="h-10 sm:h-9 px-2.5"
                  aria-label="Lật về ngày trước"
                >
                  <ChevronLeft className="h-4 w-4" />
                  <span className="hidden sm:inline">Ngày trước</span>
                </Button>

                <Input
                  type="date"
                  value={selectedDate}
                  onChange={(e) => handleSelectDate(e.target.value)}
                  aria-label="Chọn ngày trên lịch"
                  className="w-auto h-10 sm:h-9 px-2.5 text-xs font-mono"
                />

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleFlipDate(1)}
                  className="h-10 sm:h-9 px-2.5"
                  aria-label="Lật sang ngày sau"
                >
                  <span className="hidden sm:inline">Ngày sau</span>
                  <ChevronRight className="h-4 w-4" />
                </Button>

                {!isSelectedToday && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => handleSelectDate(todayStr)}
                    className="h-10 sm:h-9 px-3"
                  >
                    Hôm nay
                  </Button>
                )}
              </div>
            </div>

            {/* Quick-Flip Strip for Recent & Noted Dates */}
            <div className="border-t border-border bg-muted/20 px-3 sm:px-5 py-2 overflow-x-auto">
              <div className="flex items-center gap-1.5 min-w-max">
                {quickFlipDates.map((d) => {
                  const isActive = d.date === selectedDate;
                  const isTodayChip = d.date === todayStr;
                  const isYesterdayChip = d.date === yesterdayStr;
                  const label = isTodayChip
                    ? `Hôm nay (${formatDayShort(d.date)})`
                    : isYesterdayChip
                      ? `Hôm qua (${formatDayShort(d.date)})`
                      : formatDayShort(d.date);

                  return (
                    <button
                      key={d.date}
                      type="button"
                      onClick={() => handleSelectDate(d.date)}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-primary text-primary-foreground'
                          : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                      }`}
                    >
                      <span>{label}</span>
                      {d.pendingCount > 0 ? (
                        <span
                          className={`font-mono text-[11px] tabular-nums ${
                            isActive ? 'opacity-90' : 'text-foreground/80'
                          }`}
                        >
                          · {d.pendingCount}
                        </span>
                      ) : d.doneCount > 0 ? (
                        <span
                          className={`font-mono text-[11px] tabular-nums ${
                            isActive
                              ? 'opacity-90'
                              : 'text-emerald-600 dark:text-emerald-400'
                          }`}
                        >
                          · ✓{d.doneCount}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          {/* Optional Carry-Over Banner on Today's Page */}
          {isSelectedToday && yesterdayPending.length > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl border border-border bg-card px-4 sm:px-5 py-3">
              <div className="text-xs sm:text-sm text-foreground">
                <span>
                  Hôm qua ({formatDateShort(yesterdayStr)}) còn{' '}
                  <strong className="font-semibold font-mono tabular-nums">
                    {yesterdayPending.length}
                  </strong>{' '}
                  việc chưa xong.
                </span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleCarryOverYesterday}
                disabled={carryingOver}
                className="h-10 sm:h-9 w-full sm:w-auto"
              >
                <Forward className="h-3.5 w-3.5 text-primary" />
                {carryingOver ? 'Đang chuyển...' : 'Chuyển sang hôm nay'}
              </Button>
            </div>
          )}

          {isSelectedToday &&
            yesterdayPending.length === 0 &&
            olderPendingCount > 0 && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 sm:px-5 py-2.5">
                <p className="text-xs text-muted-foreground">
                  Còn{' '}
                  <span className="font-mono font-semibold text-foreground tabular-nums">
                    {olderPendingCount}
                  </span>{' '}
                  việc chưa xong từ các ngày trước đó.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setAllFilter('pending');
                    setViewMode('all');
                  }}
                  className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span>Xem tất cả</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

          {/* Quick-Add Form for Selected Day */}
          <form
            onSubmit={handleAddTodo}
            className="rounded-xl border border-border bg-card p-3.5 sm:p-4 space-y-2.5"
          >
            <div className="flex flex-col sm:flex-row gap-2">
              <Input
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                maxLength={CRM_LIMITS.TODO_TITLE_MAX}
                placeholder={
                  isSelectedToday
                    ? 'Thêm việc cần làm hôm nay...'
                    : `Ghi chú việc cần làm cho ngày ${formatDateShort(selectedDate)}...`
                }
                className="flex-1"
              />
              <div className="flex items-center gap-2 shrink-0">
                <Button
                  type="button"
                  variant={showAddNote ? 'secondary' : 'outline'}
                  size="sm"
                  onClick={() => setShowAddNote((v) => !v)}
                  className="h-11 sm:h-10 px-3"
                  title="Thêm ghi chú chi tiết"
                >
                  <FileText className="h-4 w-4" />
                  <span>Ghi chú</span>
                </Button>
                <Button
                  type="submit"
                  disabled={creating || !newTitle.trim()}
                  className="h-11 sm:h-10 px-4 flex-1 sm:flex-initial"
                >
                  <Plus className="h-4 w-4" />
                  <span>{creating ? 'Đang thêm...' : 'Thêm'}</span>
                </Button>
              </div>
            </div>

            {showAddNote && (
              <Textarea
                value={newNote}
                onChange={(e) => setNewNote(e.target.value)}
                maxLength={CRM_LIMITS.TODO_NOTE_MAX}
                rows={2}
                placeholder="Chi tiết, địa chỉ, số điện thoại hoặc lưu ý kèm theo..."
              />
            )}
          </form>

          {/* Daily Page Tasks + Bottom Collapsible Done Section */}
          <section className="rounded-xl border border-border bg-card overflow-hidden">
            {dailyBuckets.active.length === 0 && dailyBuckets.moved.length === 0 ? (
              <div className="px-4 py-10 text-center">
                <p className="text-sm font-medium text-foreground">
                  {dailyBuckets.completed.length > 0
                    ? 'Tất cả công việc trong ngày đã hoàn thành'
                    : isSelectedToday
                      ? 'Trang hôm nay đang trống'
                      : `Không có việc chưa xong trong ngày ${formatDateShort(selectedDate)}`}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {dailyBuckets.completed.length > 0
                    ? 'Bạn có thể mở mục Đã xong bên dưới để xem lại hoặc thêm việc mới ở trên.'
                    : 'Nhập công việc vào ô phía trên để ghi lại cho ngày này.'}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-border">
                {(() => {
                  const scopeKey = `daily:${selectedDate}`;
                  const orderedActive = applyOrderOverride(
                    dailyBuckets.active,
                    scopeKey
                  );
                  return orderedActive.map((item) =>
                    renderTodoRow(item, { scopeKey, list: orderedActive })
                  );
                })()}
                {dailyBuckets.moved.map((item) => renderTodoRow(item))}
              </div>
            )}

            {/* Collapsible "Đã xong" Section Automatically Tucked at Bottom of Day */}
            {dailyBuckets.completed.length > 0 && (
              <div className="border-t border-border">
                <button
                  type="button"
                  onClick={() => toggleDoneSection(selectedDate)}
                  aria-expanded={isDailyDoneExpanded}
                  className="flex w-full items-center justify-between gap-2 bg-muted/30 px-4 sm:px-5 py-3 text-left hover:bg-muted/50 transition-colors cursor-pointer min-h-[44px]"
                >
                  <div className="flex items-center gap-2">
                    {isDailyDoneExpanded ? (
                      <ChevronDown className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="h-4 w-4 text-muted-foreground" />
                    )}
                    <span className="text-xs font-semibold text-muted-foreground">
                      Đã xong
                    </span>
                    <span className="font-mono text-xs tabular-nums text-muted-foreground">
                      ({dailyBuckets.completed.length})
                    </span>
                  </div>
                  <span className="text-xs text-muted-foreground">
                    {isDailyDoneExpanded ? 'Thu gọn' : 'Bấm để mở xem'}
                  </span>
                </button>

                {isDailyDoneExpanded && (
                  <div className="divide-y divide-border border-t border-border bg-muted/10">
                    {dailyBuckets.completed.map((item) => renderTodoRow(item))}
                  </div>
                )}
              </div>
            )}
          </section>
        </>
      ) : (
        /* "Tất cả" Mode: Search + Filter Across Every Date */
        <>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm theo nội dung công việc, ghi chú hoặc ngày..."
                className="pl-9 pr-9"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Xóa tìm kiếm"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="inline-flex items-center rounded-xl border border-border bg-card p-1 gap-1 self-start sm:self-auto">
              {(
                [
                  { id: 'all', label: 'Tất cả' },
                  { id: 'pending', label: 'Chưa xong' },
                  { id: 'completed', label: 'Đã xong' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setAllFilter(opt.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer min-h-[34px] ${
                    allFilter === opt.id
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {allGroupedByDate.length === 0 ? (
            <section className="rounded-xl border border-border bg-card px-4 py-12 text-center">
              <p className="text-sm font-medium text-foreground">
                Không tìm thấy công việc nào phù hợp
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {searchQuery
                  ? 'Thử đổi từ khóa tìm kiếm hoặc chuyển sang chế độ Theo ngày.'
                  : 'Chuyển sang tab Theo ngày để thêm việc cần làm đầu tiên.'}
              </p>
            </section>
          ) : (
            <div className="space-y-4">
              {allGroupedByDate.map((group) => {
                const rel = getRelativeDayLabel(group.date, todayStr);
                const weekday = formatVietnameseWeekday(group.date);
                const isGroupToday = group.date === todayStr;
                const doneExpanded =
                  allFilter === 'completed' ||
                  Boolean(expandedDoneByDate[`all:${group.date}`]);

                return (
                  <section
                    key={group.date}
                    className="rounded-xl border border-border bg-card overflow-hidden"
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/25 px-4 sm:px-5 py-3">
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-foreground truncate">
                          {weekday}, {formatDateShort(group.date)}
                          {rel && (
                            <span
                              className={`ml-1.5 font-normal ${
                                isGroupToday ? 'text-primary' : 'text-muted-foreground'
                              }`}
                            >
                              · {rel}
                            </span>
                          )}
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleJumpToDatePage(group.date)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <span>Mở trang ngày</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {(group.active.length > 0 || group.moved.length > 0) && (
                      <div className="divide-y divide-border">
                        {(() => {
                          const canDragInAll =
                            !searchQuery.trim() && allFilter !== 'completed';
                          const scopeKey = `all:${group.date}`;
                          const orderedActive = canDragInAll
                            ? applyOrderOverride(group.active, scopeKey)
                            : group.active;
                          return orderedActive.map((item) =>
                            renderTodoRow(
                              item,
                              canDragInAll
                                ? { scopeKey, list: orderedActive }
                                : undefined
                            )
                          );
                        })()}
                        {group.moved.map((item) => renderTodoRow(item))}
                      </div>
                    )}

                    {group.completed.length > 0 && (
                      <div
                        className={
                          group.active.length > 0 || group.moved.length > 0
                            ? 'border-t border-border'
                            : ''
                        }
                      >
                        {allFilter !== 'completed' && (
                          <button
                            type="button"
                            onClick={() => toggleDoneSection(`all:${group.date}`)}
                            aria-expanded={doneExpanded}
                            className="flex w-full items-center justify-between gap-2 bg-muted/30 px-4 sm:px-5 py-2.5 text-left hover:bg-muted/50 transition-colors cursor-pointer min-h-[42px]"
                          >
                            <div className="flex items-center gap-2">
                              {doneExpanded ? (
                                <ChevronDown className="h-4 w-4 text-muted-foreground" />
                              ) : (
                                <ChevronRight className="h-4 w-4 text-muted-foreground" />
                              )}
                              <span className="text-xs font-semibold text-muted-foreground">
                                Đã xong ({group.completed.length})
                              </span>
                            </div>
                            <span className="text-xs text-muted-foreground">
                              {doneExpanded ? 'Thu gọn' : 'Bấm để mở xem'}
                            </span>
                          </button>
                        )}

                        {doneExpanded && (
                          <div
                            className={`divide-y divide-border bg-muted/10 ${
                              allFilter !== 'completed' ? 'border-t border-border' : ''
                            }`}
                          >
                            {group.completed.map((item) => renderTodoRow(item))}
                          </div>
                        )}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="Xóa công việc?"
        description={
          deleteTarget
            ? `Bạn có chắc muốn xóa "${deleteTarget.title}" khỏi ngày ${formatDateShort(
                deleteTarget.taskDate
              )}?`
            : ''
        }
        confirmLabel="Xóa"
        destructive
        loading={deleting}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}

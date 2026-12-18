import React, { useState, useEffect, useMemo, useRef } from 'react';
import { router, usePage } from '@inertiajs/react';
import { 
    Send, 
    RotateCcw, 
    CheckCircle2, 
    Forward, 
    FileSearch, 
    Download, 
    Bookmark, 
    MessageSquare, 
    History, 
    X,
    FileText,
    Sparkles,
    Paperclip,
    UploadCloud,
    AlertCircle,
    Check
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { AuditTrailTimeline } from '@/components/trackngo/AuditTrailTimeline';
import { documentFileUrl } from '@/lib/document-files';
import { useLiveUpdates } from '@/hooks/use-live-updates';
import { csrfHeaders } from '@/lib/csrf';

export interface TimelineEntry {
    _id: string;
    _type: 'action' | 'comment' | 'attachment';
    _date: Date;
    action?: string;
    description?: string;
    details?: string;
    user_name?: string;
    user_role?: string;
    department?: string;
    document_ref?: string;
    comment?: string;
    is_anchored?: boolean;
    quoted_text?: string;
    file_name?: string;
    file_path?: string;
    file_size?: number;
    file_type?: string;
    attachment_id?: number;
    reason?: string;
    url?: string | null;
    user?: any;
    /** The comment as the server sent it (id, file, page, Fixed) */
    raw?: any;
}

interface DiscussionAuditTimelineProps {
    document: any;
    auditTrail?: any[];
    comments?: any[];
    attachments?: any[];
    selectedSnippet?: string;
    onClearSnippet?: () => void;
    onOpenCorrectionModal?: () => void;
    className?: string;
    onActionCompleted?: () => void;
    defaultPanel?: 'discussion' | 'audit';
    /** Show an attached file in the document viewer */
    onViewAttachment?: (attachmentId: number) => void;
    /** Where a new anchored comment is: the shown supporting file (null: main document) and page */
    anchorContext?: { attachment_id: number | null; page_number: number | null };
    /** Show an anchored comment's passage in the document viewer */
    onOpenComment?: (comment: any) => void;
    /** The uploader marks anchored comments Fixed (their authors can reopen them) */
    canMarkFixed?: boolean;
    currentUserId?: number;
}

function formatBytes(bytes?: number): string {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

export function DiscussionAuditTimeline({
    document: doc,
    auditTrail = [],
    comments = [],
    attachments = [],
    selectedSnippet = '',
    onClearSnippet,
    onOpenCorrectionModal,
    className,
    onActionCompleted,
    defaultPanel = 'audit',
    onViewAttachment,
    anchorContext,
    onOpenComment,
    canMarkFixed = false,
    currentUserId,
}: DiscussionAuditTimelineProps) {
    const { auth } = usePage<any>().props;
    const authUser = auth?.user;

    // Fixed / reopened: the uploader marks an anchored comment fixed; its author (or whoever marked it) reopens it
    const [fixError, setFixError] = useState<string | null>(null);
    const setFixed = async (commentId: number, fixed: boolean) => {
        setFixError(null);
        const res = await fetch(`/documents/${doc.document_id}/comments/${commentId}/fixed`, {
            method: fixed ? 'POST' : 'DELETE',
            headers: { ...csrfHeaders(), Accept: 'application/json' },
            credentials: 'same-origin',
        });

        if (!res.ok) {
            setFixError((await res.json().catch(() => ({})))?.message || 'The comment could not be updated.');

            return;
        }

        router.reload({ only: ['dbComments', 'dbAuditTrail'] });
    };

    // Distinct Panels: 'discussion' vs 'audit' (defaults to 'audit' for real-time visibility)
    const [activePanel, setActivePanel] = useState<'discussion' | 'audit'>(defaultPanel);
    const [commentText, setCommentText] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);

    // Local state for optimistic updates and real-time polling
    const [localAudit, setLocalAudit] = useState<any[]>(auditTrail);
    const [localComments, setLocalComments] = useState<any[]>(comments);
    const [localAttachments, setLocalAttachments] = useState<any[]>(attachments);

    const discussionEndRef = useRef<HTMLDivElement>(null);
    const auditEndRef = useRef<HTMLDivElement>(null);

    // Sync when props change from Inertia visits
    useEffect(() => {
        setLocalAudit(auditTrail);
    }, [auditTrail]);

    useEffect(() => {
        setLocalComments(comments);
    }, [comments]);

    useEffect(() => {
        setLocalAttachments(attachments);
    }, [attachments]);

    // New trail entries, comments or files (shared 15 s live-update check) refresh the thread
    useLiveUpdates(['trail', 'comments', 'attachments'], () => {
        if (!doc?.document_id) return;
        fetch(`/documents/${doc.document_id}/timeline-sync`, {
            headers: { 'Accept': 'application/json' }
        })
            .then(res => res.ok ? res.json() : null)
            .then(data => {
                if (data) {
                    if (data.auditTrail) setLocalAudit(data.auditTrail);
                    if (data.comments) setLocalComments(data.comments);
                    if (data.attachments) setLocalAttachments(data.attachments);
                }
            })
            .catch(() => {
                // Silent fail in background
            });
    });

    // 1. Audit Trail Entries (strictly authenticated actions & uploads)
    const auditEntries = useMemo(() => {
        const attachmentFileNames = new Set(
            (localAttachments || []).map((att: any) => (att.file_name || '').toLowerCase())
        );

        const actionItems: TimelineEntry[] = (localAudit || []).filter((t: any) => {
            if ((t.action || '').toLowerCase() === 'add attachment') {
                const desc = (t.description || '').toLowerCase();
                for (const fn of attachmentFileNames) {
                    if (fn && desc.includes(fn)) return false;
                }
            }
            return true;
        }).map((t: any, idx: number) => {
            const dateVal = t.timestamp || t.created_at || new Date();
            const roleStr = t.user_role || t.user?.role?.role_name || (t.user?.role ? String(t.user.role) : 'User');
            const nameStr = t.user_name || (t.user ? (t.user.name || `${t.user.first_name || ''} ${t.user.last_name || ''}`.trim()) : 'User');
            
            return {
                _id: `audit-${t.audit_id || t.id || idx}-${dateVal}`,
                _type: 'action',
                _date: new Date(dateVal),
                action: t.action || 'Action',
                description: t.description || '',
                user_name: nameStr,
                user_role: roleStr,
                department: t.department || t.user?.department?.department_name || '',
                document_ref: t.document_ref || doc?.reference_number,
            };
        });

        const attachmentItems: TimelineEntry[] = (localAttachments || []).map((att: any, idx: number) => {
            const dateVal = att.created_at || new Date();
            const roleStr = att.user_role || att.user?.role?.role_name || 'User';
            const nameStr = att.user_name || att.user?.name || 'User';

            return {
                _id: `att-${att.attachment_id || att.id || idx}-${dateVal}`,
                _type: 'attachment',
                _date: new Date(dateVal),
                action: 'Add Attachment',
                file_name: att.file_name,
                file_path: att.file_path,
                file_size: att.file_size,
                file_type: att.file_type,
                attachment_id: att.attachment_id,
                reason: att.reason,
                url: att.url || documentFileUrl(att.document_id ?? doc?.document_id, 'attachment', att.file_path, att.attachment_id),
                user_name: nameStr,
                user_role: roleStr,
                document_ref: doc?.reference_number,
                description: `Uploaded corrected attachment: ${att.file_name}${att.reason ? ` (Note: ${att.reason})` : ''}`,
            };
        });

        const merged = [...actionItems, ...attachmentItems];
        merged.sort((a, b) => b._date.getTime() - a._date.getTime()); // Latest first in audit panel
        return merged;
    }, [localAudit, localAttachments, doc?.reference_number]);

    // 2. Discussion Entries (strictly user messages & anchored comments)
    const discussionEntries = useMemo(() => {
        const commentItems: TimelineEntry[] = (localComments || []).map((c: any, idx: number) => {
            const dateVal = c.created_at || new Date();
            const roleStr = c.user_role || c.user?.role?.role_name || (c.user?.role ? String(c.user.role) : 'User');
            const nameStr = c.user_name || (c.user ? (c.user.name || `${c.user.first_name || ''} ${c.user.last_name || ''}`.trim()) : 'User');

            return {
                _id: `comment-${c.comment_id || c.id || idx}-${dateVal}`,
                _type: 'comment',
                _date: new Date(dateVal),
                comment: c.comment,
                is_anchored: Boolean(c.is_anchored),
                quoted_text: c.quoted_text,
                user_name: nameStr,
                user_role: roleStr,
                document_ref: doc?.reference_number,
                raw: c,
            };
        });

        commentItems.sort((a, b) => a._date.getTime() - b._date.getTime()); // Chronological reading order
        return commentItems;
    }, [localComments, doc?.reference_number]);

    // Handle Comment Submission
    const handleSendComment = (e?: React.FormEvent) => {
        if (e) e.preventDefault();
        const trimmed = commentText.trim();
        if (!trimmed || isSubmitting) return;

        setIsSubmitting(true);
        const quoted = selectedSnippet.trim() || null;
        const isAnchored = Boolean(quoted);

        // Optimistic UI updates
        const now = new Date();
        const optimisticComment: any = {
            id: `opt-comment-${Date.now()}`,
            comment: trimmed,
            is_anchored: isAnchored,
            quoted_text: quoted,
            created_at: now.toISOString(),
            user_name: authUser?.name || 'You',
            user_role: authUser?.role_label || authUser?.role?.role_name || 'User',
        };

        const optimisticAudit: any = {
            id: `opt-audit-${Date.now()}`,
            action: isAnchored ? 'Anchor' : 'Comment',
            description: isAnchored 
                ? `Anchored note added: "${(quoted ?? '').substring(0, 50)}..." — ${trimmed}`
                : trimmed,
            document_ref: doc?.reference_number,
            timestamp: now.toISOString(),
            user_name: authUser?.name || 'You',
            user_role: authUser?.role_label || authUser?.role?.role_name || 'User',
        };

        setLocalComments(prev => [...prev, optimisticComment]);
        setLocalAudit(prev => [...prev, optimisticAudit]);
        setCommentText('');
        if (onClearSnippet) onClearSnippet();

        router.post(`/documents/${doc.document_id}/comments`, {
            comment: trimmed,
            quoted_text: quoted,
            // An anchored comment remembers the file and page its passage is on
            ...(quoted && anchorContext ? anchorContext : {}),
        }, {
            preserveScroll: true,
            preserveState: true,
            onFinish: () => {
                setIsSubmitting(false);
                if (onActionCompleted) onActionCompleted();
                setTimeout(() => {
                    discussionEndRef.current?.scrollIntoView({ behavior: 'smooth' });
                }, 100);
            },
        });
    };

    const getActionBadge = (actionStr: string = '') => {
        const act = actionStr.toLowerCase();
        if (act.includes('attachment')) {
            return {
                label: 'Add Attachment',
                icon: <Paperclip className="h-3.5 w-3.5" />,
                bg: 'bg-emerald-50 text-emerald-700 border-emerald-200',
            };
        }
        if (act.includes('submit')) {
            return {
                label: 'Submit',
                icon: <Send className="h-3.5 w-3.5" />,
                bg: 'bg-blue-50 text-blue-700 border-blue-200',
            };
        }
        if (act.includes('anchor')) {
            return {
                label: 'Anchor',
                icon: <Bookmark className="h-3.5 w-3.5" />,
                bg: 'bg-violet-50 text-violet-700 border-violet-200',
            };
        }
        if (act.includes('endorse') || act.includes('forward')) {
            return {
                label: 'Endorse',
                icon: <Forward className="h-3.5 w-3.5" />,
                bg: 'bg-indigo-50 text-indigo-700 border-indigo-200',
            };
        }
        if (act.includes('review')) {
            return {
                label: 'Review',
                icon: <FileSearch className="h-3.5 w-3.5" />,
                bg: 'bg-amber-50 text-amber-700 border-amber-200',
            };
        }
        if (act.includes('export')) {
            return {
                label: 'Export',
                icon: <Download className="h-3.5 w-3.5" />,
                bg: 'bg-teal-50 text-teal-700 border-teal-200',
            };
        }
        if (act.includes('return')) {
            return {
                label: 'Return',
                icon: <RotateCcw className="h-3.5 w-3.5" />,
                bg: 'bg-rose-50 text-rose-700 border-rose-200',
            };
        }
        if (act.includes('receive') || act.includes('accept')) {
            return {
                label: 'Receive',
                icon: <CheckCircle2 className="h-3.5 w-3.5" />,
                bg: 'bg-sky-50 text-sky-700 border-sky-200',
            };
        }
        return {
            label: actionStr,
            icon: <History className="h-3.5 w-3.5" />,
            bg: 'bg-slate-50 text-slate-700 border-slate-200',
        };
    };

    return (
        <div className={cn("flex flex-col rounded-[8px] border border-slate-200 bg-white overflow-hidden", className)}>
            {/* Tabs (status and the returned notice are shown once, at the top of the page) */}
            <div className="flex items-center gap-1 border-b border-slate-200 px-3 pt-2">
                {([
                    ['discussion', 'Discussion', discussionEntries.length],
                    ['audit', 'Audit Trail', auditEntries.length],
                ] as const).map(([panel, label, count]) => (
                    <button
                        key={panel}
                        type="button"
                        onClick={() => setActivePanel(panel)}
                        className={cn(
                            "-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-[14px] font-medium transition-colors",
                            activePanel === panel
                                ? "border-[var(--tng-blue-600)] text-[var(--tng-blue-700)]"
                                : "border-transparent text-slate-500 hover:text-slate-800"
                        )}
                    >
                        {label}
                        <span className="rounded-full bg-slate-100 px-1.5 text-[11px] font-semibold text-slate-600">{count}</span>
                    </button>
                ))}
            </div>

            {/* ── PANEL 1: DISCUSSION PANEL ── */}
            {activePanel === 'discussion' && (
                <div className="flex flex-col flex-1 min-h-[380px]">
                    {/* Discussion Message List */}
                    <div className="flex-1 overflow-y-auto tng-scrollbar p-4 space-y-3.5 max-h-[460px]">
                        {discussionEntries.length > 0 ? (
                            discussionEntries.map((item) => (
                                <div
                                    key={item._id}
                                    className="rounded-[8px] border border-slate-200/90 bg-white p-3.5 transition-all hover:border-slate-300"
                                >
                                    <div className="flex items-center justify-between gap-2 mb-1.5">
                                        <div className="flex items-center gap-2">
                                            <div className="h-6 w-6 rounded-full bg-blue-100 border border-blue-200 flex items-center justify-center text-[11px] font-bold text-blue-700 uppercase">
                                                {(item.user_name || 'U').substring(0, 2)}
                                            </div>
                                            <span className="text-[14px] font-semibold text-slate-900">
                                                {item.user_name}
                                            </span>
                                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 border border-slate-200">
                                                {item.user_role}
                                            </span>
                                            {item.is_anchored && (
                                                <span className="inline-flex items-center gap-1 rounded bg-violet-50 px-1.5 py-0.5 text-[11px] font-medium text-violet-700 border border-violet-200">
                                                    <Bookmark className="h-3 w-3" />
                                                    Anchored
                                                </span>
                                            )}
                                        </div>
                                        <span className="text-[12px] font-medium text-slate-400">
                                            {item._date.toLocaleString('en-US', {
                                                month: 'short',
                                                day: 'numeric',
                                                hour: 'numeric',
                                                minute: '2-digit',
                                                hour12: true
                                            })}
                                        </span>
                                    </div>

                                    {/* Anchored Quote Passage: opens the file at that passage */}
                                    {item.is_anchored && item.quoted_text && (
                                        <button
                                            type="button"
                                            onClick={() => onOpenComment?.(item.raw)}
                                            disabled={!onOpenComment || !item.raw?.id}
                                            title="Show it in the document"
                                            className={cn(
                                                'mb-2 flex w-full items-start gap-1.5 rounded-r-[6px] border-l-4 p-2 text-left text-[13px] italic transition-colors',
                                                item.raw?.fixed_at ? 'border-emerald-400 bg-emerald-50/60 text-emerald-900' : 'border-violet-500 bg-violet-50/70 text-violet-900',
                                                onOpenComment && item.raw?.id && 'cursor-pointer hover:bg-violet-100',
                                            )}
                                        >
                                            <Bookmark className="h-3.5 w-3.5 text-violet-600 shrink-0 mt-0.5" />
                                            <span className="flex-1">"{item.quoted_text}"</span>
                                            {item.raw?.page_number && <span className="shrink-0 not-italic text-[11px] font-medium text-violet-700">p. {item.raw.page_number}</span>}
                                        </button>
                                    )}

                                    {/* 14px body text */}
                                    <p className="text-[14px] text-slate-800 leading-relaxed whitespace-pre-wrap">
                                        {item.comment}
                                    </p>

                                    {/* Fixed: marked by the uploader; reopened by the comment's author */}
                                    {item.is_anchored && item.raw?.id && (
                                        <div className="mt-2 flex items-center justify-between gap-2">
                                            {item.raw.fixed_at ? (
                                                <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-emerald-700">
                                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                                    Fixed{item.raw.fixed_by_name ? ` by ${item.raw.fixed_by_name}` : ''}
                                                </span>
                                            ) : <span />}
                                            {!item.raw.fixed_at && canMarkFixed && Number(item.raw.user_id) !== Number(currentUserId) && (
                                                <button type="button" onClick={() => setFixed(Number(item.raw.id), true)} className="rounded-md border border-emerald-300 px-2 py-0.5 text-[12px] font-semibold text-emerald-700 hover:bg-emerald-50">
                                                    Mark fixed
                                                </button>
                                            )}
                                            {item.raw.fixed_at && (Number(item.raw.user_id) === Number(currentUserId) || Number(item.raw.fixed_by) === Number(currentUserId)) && (
                                                <button type="button" onClick={() => setFixed(Number(item.raw.id), false)} className="text-[12px] font-medium text-slate-600 hover:underline">
                                                    {Number(item.raw.user_id) === Number(currentUserId) ? 'Reopen' : 'Undo'}
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </div>
                            ))
                        ) : (
                            <div className="flex flex-col items-center justify-center h-full py-12 text-center text-slate-400">
                                <MessageSquare className="h-8 w-8 text-slate-300 mb-2" />
                                <p className="text-[14px] font-semibold text-slate-700">No discussion messages yet</p>
                                <p className="text-[12px] text-slate-400 mt-0.5">
                                    Leave notes or select text in the viewer to post an anchored comment.
                                </p>
                            </div>
                        )}
                        {fixError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[13px] font-medium text-red-700">{fixError}</p>}
                        <div ref={discussionEndRef} />
                    </div>

                    {/* Active Anchored Snippet Banner */}
                    {selectedSnippet && (
                        <div className="border-t border-violet-200 bg-violet-50/90 px-4 py-2 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 truncate text-[13px] text-violet-900">
                                <Bookmark className="h-4 w-4 text-violet-600 shrink-0" />
                                <span className="font-semibold text-violet-800 shrink-0">Anchoring to text:</span>
                                <span className="truncate italic">"{selectedSnippet}"</span>
                            </div>
                            <button
                                type="button"
                                onClick={onClearSnippet}
                                className="rounded p-1 text-violet-400 hover:bg-violet-200 hover:text-violet-800 transition-colors"
                            >
                                <X className="h-3.5 w-3.5" />
                            </button>
                        </div>
                    )}

                    {/* Confidential: the discussion belongs to the sender and recipients only */}
                    {doc?.is_confidential_hidden ? (
                        <p className="border-t border-slate-200 bg-slate-50/50 px-4 py-3 text-[13px] text-slate-500">
                            Confidential document — the discussion is visible to its sender and recipients only.
                        </p>
                    ) : (
                    <form onSubmit={handleSendComment} className="border-t border-slate-200 bg-slate-50/50 p-3 flex items-center gap-2">
                        <input
                            type="text"
                            value={commentText}
                            onChange={(e) => setCommentText(e.target.value)}
                            placeholder={selectedSnippet ? "Type anchored note about selected text..." : "Write a message or observation..."}
                            className="flex-1 rounded-[8px] border border-slate-200 bg-white px-3.5 py-2.5 text-[14px] text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 shadow-2xs"
                        />
                        <button
                            type="submit"
                            disabled={!commentText.trim() || isSubmitting}
                            className={cn(
                                "inline-flex items-center gap-1.5 rounded-[8px] px-4 py-2.5 text-[14px] font-semibold text-white transition-all shrink-0",
                                commentText.trim() && !isSubmitting
                                    ? "bg-blue-600 hover:bg-blue-700 active:scale-98"
                                    : "bg-slate-300 cursor-not-allowed shadow-none"
                            )}
                        >
                            {isSubmitting ? (
                                <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                            ) : (
                                <>
                                    <Send className="h-4 w-4" />
                                    Send
                                </>
                            )}
                        </button>
                    </form>
                    )}
                </div>
            )}

            {/* ── PANEL 2: AUDIT TRAIL PANEL (Vertical Timeline Style) ── */}
            {activePanel === 'audit' && (
                <div className="flex flex-col flex-1 min-h-[380px]">
                    <div className="flex-1 overflow-y-auto tng-scrollbar p-4 max-h-[560px]">
                        <AuditTrailTimeline
                            entries={auditEntries}
                            documentRef={doc?.reference_number || doc?.tracking_number}
                            onViewFile={onViewAttachment}
                        />
                        <div ref={auditEndRef} />
                    </div>
                </div>
            )}
        </div>
    );
}

export default DiscussionAuditTimeline;

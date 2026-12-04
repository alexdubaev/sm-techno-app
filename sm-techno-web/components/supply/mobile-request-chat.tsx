'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Image from 'next/image';
import { ChevronDown, Download, FileText, Image as ImageIcon, X } from 'lucide-react';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { DueBadge } from '@/components/requests/request-status-chip';
import { dueView } from '@/components/requests/request-status';
import { fetchSupplyPhoto, supplyDate, supplyPhotoType, type ChatFile, type ChatMessage, type Thread } from './supply-api';

const card = 'crm-panel p-3';
const control = 'app-action-button app-action-button--secondary min-h-11 gap-2 px-3';

function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} Б`;
  const precision = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
  if (bytes < 1024 * 1024) return `${precision.format(bytes / 1024)} КБ`;
  return `${precision.format(bytes / (1024 * 1024))} МБ`;
}

type AttachmentProps = {
  file: ChatFile;
  companyId: string;
  url: string;
  download: (fileId: number, filename: string) => Promise<void>;
};

function PhotoPreview({ companyId, url, file, download, compact }: AttachmentProps & { compact?: boolean }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [intersected, setIntersected] = useState(false);
  const [open, setOpen] = useState(false);
  const [objectUrl, setObjectUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const type = supplyPhotoType(file.filename);
  const shouldLoad = intersected || open;

  useEffect(() => {
    const target = trigger.current;
    if (!target || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      setIntersected(true);
      observer.disconnect();
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!type || !shouldLoad) return;
    const controller = new AbortController();
    let previewUrl: string | undefined;
    void fetchSupplyPhoto(companyId, `${url}/files/${file.id}`, type, controller.signal).then((value) => {
      if (controller.signal.aborted) {
        URL.revokeObjectURL(value);
        return;
      }
      previewUrl = value;
      setObjectUrl(value);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => {
      controller.abort();
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [companyId, url, file.id, type, shouldLoad]);

  const photo = objectUrl && !failed;
  return <Dialog open={open} onOpenChange={(value) => { if (value) setIntersected(true); setOpen(value); }}>
    <DialogTrigger ref={trigger} aria-label={`Открыть фото ${file.filename}`}
      className={compact
        ? 'crm-control grid size-14 shrink-0 place-items-center overflow-hidden'
        : 'crm-control grid w-full gap-2 overflow-hidden p-2 text-left text-sm'}>
      {photo
        ? <Image unoptimized width={640} height={480} src={objectUrl} alt="" onError={() => setFailed(true)}
          className={compact ? 'size-full object-cover' : 'max-h-52 w-full rounded-lg object-cover'} />
        : <ImageIcon className={compact ? 'size-6' : 'size-5'} aria-hidden />}
      {!compact && <span className="[overflow-wrap:anywhere]">{file.filename}</span>}
    </DialogTrigger>
    <DialogContent className="crm-request-ui crm-photo-dialog sm:max-w-2xl" showCloseButton={false}>
      <DialogTitle className="pr-10 [overflow-wrap:anywhere]">{file.filename}</DialogTitle>
      <DialogDescription className="sr-only">Фото из переписки по заявке</DialogDescription>
      <DialogClose aria-label="Закрыть фото" className="crm-control absolute right-2 top-1 grid size-11 place-items-center">
        <X className="size-5" aria-hidden />
      </DialogClose>
      {photo && <Image unoptimized width={960} height={720} src={objectUrl} alt={file.filename} onError={() => setFailed(true)}
        className="max-h-[65dvh] w-full rounded-lg object-contain" />}
      {failed && <p>Предпросмотр недоступен.</p>}
      {!photo && !failed && <output>Загружаем фото…</output>}
      <button type="button" className={`${control} justify-self-start`} onClick={() => void download(file.id, file.filename)}>
        <Download className="size-4" aria-hidden /> Скачать фото
      </button>
    </DialogContent>
  </Dialog>;
}

export function MobileChatAttachment({ file, companyId, url, download }: AttachmentProps) {
  if (supplyPhotoType(file.filename)) return <PhotoPreview file={file} companyId={companyId} url={url} download={download} />;
  return <button type="button" className="crm-control flex min-h-11 w-full items-center gap-2 px-2 text-left text-sm"
    aria-label={`Скачать ${file.filename}`} onClick={() => void download(file.id, file.filename)}>
    <FileText className="size-5 shrink-0" aria-hidden />
    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{file.filename}</span>
    <Download className="size-4 shrink-0" aria-hidden />
  </button>;
}

export function MobileFileList({ companyId, messages, url, download, loading, complete }: Omit<AttachmentProps, 'file'> & {
  messages: ChatMessage[]; loading: boolean; complete: boolean;
}) {
  const attachments = [...messages].reverse().flatMap((message) => message.files.map((file) => ({ message, file })));
  return <>
    {!!attachments.length && <ul aria-label="Вложения заявки" className="grid min-w-0 gap-2">
      {attachments.map(({ file, message }) => <li key={file.id} className={`${card} flex min-w-0 items-center gap-3`}>
        {supplyPhotoType(file.filename)
          ? <PhotoPreview compact file={file} companyId={companyId} url={url} download={download} />
          : <span className="crm-control grid size-14 shrink-0 place-items-center">
            <FileText className="size-6" aria-hidden />
          </span>}
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold [overflow-wrap:anywhere]">{file.filename}</p>
          <p className="text-xs text-[var(--text-secondary)] [overflow-wrap:anywhere]">{message.actor_name}</p>
          <p className="text-xs text-[var(--text-secondary)]">
            <time>{supplyDate(message.created_at)}</time> · {formatFileSize(file.size)}
          </p>
        </div>
        <button type="button" className="crm-control grid size-11 shrink-0 place-items-center"
          aria-label={`Скачать ${file.filename}`} onClick={() => void download(file.id, file.filename)}>
          <Download className="size-5" aria-hidden />
        </button>
      </li>)}
    </ul>}
    {loading && <output className="text-sm">Загружаем вложения…</output>}
    {!attachments.length && complete && <p className="text-sm text-[var(--text-secondary)]">Вложений пока нет.</p>}
  </>;
}

export function MobileSupplySummary({ thread, messages, creatorUserId, creatorName, assigneeUserId, loading }: {
  thread: Thread; messages: ChatMessage[]; creatorUserId?: number | null; creatorName?: string | null;
  assigneeUserId?: number; loading: boolean;
}) {
  const handoff = messages.find((message) => message.kind === 'handoff');
  const participants = new Map<number, string>();
  for (const message of messages) {
    if (message.actor_user_id !== creatorUserId && message.actor_user_id !== assigneeUserId) {
      participants.set(message.actor_user_id, message.actor_name);
    }
  }
  // Статус снабжения показывает шапка заявки (чип из словаря), здесь — срок, передача и участники.
  return <div className="grid min-w-0 gap-2">
    <div className={`${card} grid gap-2`}>
      <h2 className="font-semibold">Снабжение</h2>
      {thread.supply ? <dl className="grid gap-2 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          {/* После ответа срок не показывается (словарь): вместо него время ответа. */}
          <dt className="text-[var(--text-secondary)]">{thread.supply.answered_at ? 'Ответ' : 'Срок ответа'}</dt>
          <dd>{thread.supply.answered_at ? supplyDate(thread.supply.answered_at)
            : thread.supply.due_at ? <DueBadge view={dueView(thread.supply.due_at, false)} /> : 'Не указан'}</dd>
        </div>
        {handoff?.body.trim() && <div>
          <dt className="text-[var(--text-secondary)]">Описание передачи</dt>
          <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{handoff.body}</dd>
        </div>}
      </dl> : <p className="text-sm text-[var(--text-secondary)]">Заявка ещё не передана в снабжение.</p>}
    </div>
    {(creatorName || thread.supply) && <details className={`${card} group grid gap-2`}>
      {/* Свёрнутый блок: шеврон показывает, что он раскрывается (иначе выглядит пустой панелью). */}
      <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 font-semibold">
        Участники
        <ChevronDown className="size-4 shrink-0 text-[var(--text-secondary)] transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      <dl className="grid gap-2 text-sm">
        {creatorName && <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
          <dt className="text-[var(--text-secondary)]">Создатель заявки</dt><dd className="[overflow-wrap:anywhere]">{creatorName}</dd>
        </div>}
        {thread.supply && <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
          <dt className="text-[var(--text-secondary)]">Снабженец</dt>
          <dd className="[overflow-wrap:anywhere]">{thread.supply.assignee_name || 'Не назначен'}</dd>
        </div>}
        {[...participants].map(([id, name]) => <div key={id} className="flex flex-wrap justify-between gap-x-3 gap-y-1">
          <dt className="text-[var(--text-secondary)]">Участник переписки</dt><dd className="[overflow-wrap:anywhere]">{name}</dd>
        </div>)}
      </dl>
      {loading && <output className="text-xs text-[var(--text-secondary)]">Загружаем историю передачи…</output>}
    </details>}
  </div>;
}

/** Итоговый ответ снабжения: исполнитель, время, текст, файлы; ниже — действия (например, сделка). */
export function SupplyAnswerCard({ message, companyId, url, download, children }: Omit<AttachmentProps, 'file'> & {
  message: ChatMessage; children?: ReactNode;
}) {
  return <section aria-label="Ответ снабжения" className={`${card} grid min-w-0 gap-2`}>
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h2 className="crm-badge crm-badge--ready w-fit rounded-md px-2 py-1 text-sm font-semibold">Ответ снабжения</h2>
      <p className="text-xs text-[var(--text-secondary)]">{message.actor_name} · {supplyDate(message.created_at)}</p>
    </div>
    {message.body && <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{message.body}</p>}
    {message.files.map((file) => <MobileChatAttachment key={file.id} file={file} companyId={companyId} url={url} download={download} />)}
    {children}
  </section>;
}

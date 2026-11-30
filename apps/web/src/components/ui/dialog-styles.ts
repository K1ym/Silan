const DIALOG_BACKDROP_BASE_CLASS =
  "fixed inset-0 z-50 transition-opacity duration-(--silan-dur-enter,150ms) ease-out data-ending-style:opacity-0 data-ending-style:duration-(--silan-dur-exit,100ms) data-starting-style:opacity-0 motion-reduce:transition-none";

const DIALOG_BACKDROP_CLASS = `dialog-backdrop ${DIALOG_BACKDROP_BASE_CLASS}`;
const DIALOG_MEDIA_BACKDROP_CLASS = `${DIALOG_BACKDROP_BASE_CLASS} bg-black/75 backdrop-blur-none`;

const DIALOG_POPUP_BASE_CLASS =
  "-translate-y-[calc(1.25rem*var(--nested-dialogs))] relative flex min-h-0 w-full min-w-0 scale-[calc(1-0.1*var(--nested-dialogs))] flex-col opacity-[calc(1-0.1*var(--nested-dialogs))] outline-none transition-[opacity,transform,scale,translate] duration-(--silan-dur-enter,150ms) ease-(--silan-ease-out) data-starting-style:opacity-0 data-starting-style:scale-[0.97] data-ending-style:opacity-0 data-ending-style:scale-[0.98] data-ending-style:duration-(--silan-dur-exit,100ms) data-ending-style:ease-out motion-reduce:transition-none [-webkit-app-region:no-drag]";

const DIALOG_POPUP_CLASS = `${DIALOG_POPUP_BASE_CLASS} rounded-xl bg-popover shadow-silan-overlay`;
const DIALOG_MEDIA_POPUP_CLASS = `${DIALOG_POPUP_BASE_CLASS} max-h-[92vh] w-auto max-w-[92vw] overflow-visible rounded-none border border-transparent bg-transparent p-0 shadow-none`;

const DIALOG_MOBILE_SHEET_CLASS =
  "max-sm:max-w-none max-sm:rounded-none max-sm:opacity-[calc(1-min(var(--nested-dialogs),1))]";

export {
  DIALOG_BACKDROP_CLASS,
  DIALOG_MEDIA_BACKDROP_CLASS,
  DIALOG_MOBILE_SHEET_CLASS,
  DIALOG_POPUP_CLASS,
  DIALOG_MEDIA_POPUP_CLASS,
};

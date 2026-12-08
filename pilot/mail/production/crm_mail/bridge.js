(() => {
  if (window.matchMedia('(display-mode: standalone) and (pointer: fine)').matches) {
    const preventPinch = (event) => {
      if (event.ctrlKey) event.preventDefault();
    };
    const options = { capture: true, passive: false };
    window.addEventListener('wheel', preventPinch, options);

    // The preview and TinyMCE documents each receive their own wheel events.
    const bindFrame = (frame) => {
      frame?.contentDocument?.defaultView?.addEventListener('wheel', preventPinch, options);
    };
    const mailFrames = '#messagecontframe, #composebody_ifr';
    document.querySelectorAll(mailFrames).forEach(bindFrame);
    document.addEventListener('load', (event) => {
      if (event.target instanceof HTMLIFrameElement && event.target.matches(mailFrames)) {
        bindFrame(event.target);
      }
    }, true);
  }

  const crmOrigin = () => window.rcmail?.env?.crm_mail_origin || document.body?.dataset.crmOrigin;
  const MAIL_ORIGIN = window.location.origin;
  const notify = (status, detail) => {
    window.parent.postMessage({ type: 'sm-techno-mail', status, detail }, crmOrigin());
  };

  if (document.body?.dataset.crmMailDenied) {
    notify('denied', document.querySelector('#crm-mail-denial')?.textContent);
    return;
  }

  if (document.documentElement.classList.contains('iframe')) {
    const notifyPreview = () => {
      if (!document.querySelector('#message-header') || !document.querySelector('#messagebody')) return false;
      window.parent.postMessage({ type: 'sm-techno-mail-preview-ready' }, MAIL_ORIGIN);
      return true;
    };

    // Hidden WebKit preview frames can stall after parsing their message but before DOMContentLoaded.
    if (window.parent !== window && !notifyPreview()) {
      const stopObserving = () => {
        observer.disconnect();
        window.clearTimeout(timeout);
      };
      const observer = new MutationObserver(() => {
        if (notifyPreview()) stopObserving();
      });
      const timeout = window.setTimeout(stopObserving, 10_000);
      observer.observe(document.documentElement, { childList: true, subtree: true });
      window.addEventListener('pagehide', stopObserving, { once: true });
    }
    return;
  }

  window.addEventListener('DOMContentLoaded', () => {
    const endpoint = window.rcmail?.env?.crm_mail_check_url;
    if (!endpoint) return;

    const root = document.documentElement;
    const scopedReply = Boolean(window.rcmail.env.crm_mail_client_reply);
    if (scopedReply) {
      root.dataset.crmMailClientReply = 'true';
      document.querySelector('#compose-subject')?.setAttribute('readonly', '');
      window.rcmail.addEventListener('plugin.crm-mail-reply-recorded', () => notify('reply-sent'));
      window.rcmail.addEventListener('plugin.crm-mail-reply-receipt-pending', () => notify('reply-pending'));
    }
    const preview = document.querySelector('#layout-content > .iframe-wrapper > iframe');
    const syncPreviewTheme = () => {
      const previewRoot = preview?.contentDocument?.documentElement;
      if (previewRoot) previewRoot.dataset.crmMailTheme = root.dataset.crmMailTheme;
    };
    root.dataset.crmMailTheme = 'classic';
    preview?.addEventListener('load', syncPreviewTheme);
    syncPreviewTheme();
    window.addEventListener('message', (event) => {
      if (event.origin === MAIL_ORIGIN && event.source === preview?.contentWindow
        && event.data?.type === 'sm-techno-mail-preview-ready') {
        syncPreviewTheme();
        const pane = preview.closest('#layout-content');
        const previewDocument = preview.contentDocument;
        if (!window.matchMedia('(width <= 768px)').matches || !pane?.classList.contains('hidden')
          || !window.rcmail.preview_id || !previewDocument?.querySelector('#message-header')) return;

        const nativeSelection = window.rcmail.params_from_uid(window.rcmail.preview_id);
        const previewQuery = new URL(previewDocument.URL).searchParams;
        if (previewQuery.get('_action') !== 'preview' || previewQuery.get('_uid') !== nativeSelection._uid
          || previewQuery.get('_mbox') !== nativeSelection._mbox) return;

        window.rcmail.triggerEvent('show-content', { obj: preview, mode: 'preview' });
        window.rcmail.unlock_frame();
        return;
      }

      if (event.origin !== crmOrigin() || event.source !== window.parent) return;
      if (event.data?.type !== 'sm-techno-mail-theme') return;
      const { theme } = event.data;
      if (theme !== 'classic' && theme !== 'glassy') return;

      root.dataset.crmMailTheme = theme;
      syncPreviewTheme();
    });

    // Expose the native picker beside the send control when Elastic uses its compact footer.
    const uploadButton = document.querySelector('#compose-attachments .upload-form button.attach');
    const composeCommands = document.querySelector('.action-compose #layout-content > .content-frame-navigation > .buttons');
    if (!scopedReply && uploadButton && composeCommands) {
      const attachment = document.createElement('button');
      const label = document.createElement('span');
      attachment.type = 'button';
      attachment.className = 'btn btn-secondary mail-pilot-attach';
      label.className = 'inner';
      label.textContent = uploadButton.textContent.trim();
      attachment.append(label);
      attachment.addEventListener('click', () => uploadButton.click());
      composeCommands.append(attachment);
    }

    let checking = false;
    let active = true;
    const conceal = () => { document.documentElement.style.visibility = 'hidden'; };
    const check = async () => {
      if (!active || checking) return;
      checking = true;
      try {
        const response = await fetch(endpoint, { cache: 'no-store', credentials: 'same-origin' });
        if (response.status !== 204) throw new Error('Mail authorization unavailable');
        if (response.headers.get('X-CRM-Mail-Reply-Recorded') === '1') notify('reply-sent');
        if (document.visibilityState === 'visible') document.documentElement.style.visibility = '';
      } catch {
        active = false;
        conceal();
        notify('denied');
      } finally {
        checking = false;
      }
    };

    window.addEventListener('pagehide', conceal);
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) void check();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') conceal();
      else void check();
    });
    window.setInterval(() => { if (!document.hidden) void check(); }, 10_000);
    notify('ready');
  });
})();

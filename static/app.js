(() => {
  const form = document.getElementById('generateForm');
  const promptInput = document.getElementById('promptInput');
  const charCount = document.getElementById('charCount');
  const styleSelect = document.getElementById('styleSelect');
  const generateBtn = document.getElementById('generateBtn');
  const generateBtnLabel = document.getElementById('generateBtnLabel');
  const generateSpinner = document.getElementById('generateSpinner');
  const formError = document.getElementById('formError');
  const formErrorText = document.getElementById('formErrorText');
  const modeNote = document.getElementById('modeNote');

  const canvasEmpty = document.getElementById('canvasEmpty');
  const canvasImage = document.getElementById('canvasImage');
  const canvasLoading = document.getElementById('canvasLoading');
  const canvasLoadingText = document.getElementById('canvasLoadingText');
  const resultFooter = document.getElementById('resultFooter');
  const resultPrompt = document.getElementById('resultPrompt');
  const resultMeta = document.getElementById('resultMeta');
  const downloadBtn = document.getElementById('downloadBtn');
  const copyPromptBtn = document.getElementById('copyPromptBtn');
  const fullsizeBtn = document.getElementById('fullsizeBtn');
  const regenerateBtn = document.getElementById('regenerateBtn');

  const historyGrid = document.getElementById('historyGrid');
  const historyEmpty = document.getElementById('historyEmpty');
  const historyCount = document.getElementById('historyCount');

  const modalBackdrop = document.getElementById('modalBackdrop');
  const modalImage = document.getElementById('modalImage');
  const modalCaption = document.getElementById('modalCaption');
  const modalDownload = document.getElementById('modalDownload');
  const modalCloseBtn = document.getElementById('modalCloseBtn');
  const toastEl = document.getElementById('toast');

  const initialDataEl = document.getElementById('initialData');
  let initialState = { latest: null, history: [], liveConfigured: false };
  if (initialDataEl) {
    try {
      initialState = JSON.parse(initialDataEl.textContent || '{}');
    } catch {
      initialState = { latest: null, history: [], liveConfigured: false };
    }
  }

  let currentMode = 'demo';
  let currentAspect = '1:1';
  let currentItem = initialState.latest || null;
  let historyItems = Array.isArray(initialState.history) ? initialState.history : [];
  let isGenerating = false;
  let toastTimer = null;

  function showToast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.add('hidden');
    }, 2800);
  }

  function showError(message) {
    if (!formError || !formErrorText) return;
    formErrorText.textContent = message;
    formError.classList.remove('hidden');
  }

  function clearError() {
    if (!formError) return;
    formError.classList.add('hidden');
  }

  function formatStyleLabel(style) {
    if (!style) return 'Natural';
    return style.charAt(0).toUpperCase() + style.slice(1);
  }

  function extractFilename(contentDisposition, fallback) {
    if (!contentDisposition) return fallback;
    const utf8Match = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf8Match && utf8Match[1]) {
      try {
        return decodeURIComponent(utf8Match[1]);
      } catch {
        // fall through
      }
    }
    const plainMatch = contentDisposition.match(/filename="([^"]+)"/i);
    if (plainMatch && plainMatch[1]) {
      return plainMatch[1];
    }
    return fallback;
  }

  async function downloadVerifiedImage(url, fallbackFilename, triggerEl) {
    clearError();
    if (!url || url === '#') {
      showError('No image is available to download yet.');
      return;
    }

    const originalText = triggerEl ? triggerEl.textContent : '';
    if (triggerEl && triggerEl.tagName === 'A') {
      triggerEl.setAttribute('aria-busy', 'true');
    }

    try {
      const resp = await fetch(url, {
        method: 'GET',
        credentials: 'same-origin',
        headers: { 'X-Requested-With': 'fetch' },
      });

      if (resp.status === 401) {
        const msg = 'Your session expired. Please sign in again to download images.';
        showError(msg);
        showToast(msg);
        return;
      }

      if (!resp.ok) {
        let errMsg = 'Could not download this image. Please try regenerating it.';
        try {
          const data = await resp.json();
          if (data && typeof data.error === 'string') errMsg = data.error;
        } catch {
          // keep fallback message
        }
        showError(errMsg);
        showToast(errMsg);
        return;
      }

      const contentType = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!contentType.startsWith('image/')) {
        const msg = 'Download failed because the server did not return a valid image file.';
        showError(msg);
        showToast(msg);
        return;
      }

      const blob = await resp.blob();
      if (!blob || blob.size === 0) {
        const msg = 'Download failed because the image file was empty.';
        showError(msg);
        showToast(msg);
        return;
      }

      const filename = extractFilename(
        resp.headers.get('content-disposition'),
        fallbackFilename || 'image-studio.jpg',
      );
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
      showToast(`Downloaded ${filename}`);
    } catch {
      const msg = 'Network error while downloading the image. Please try again.';
      showError(msg);
      showToast(msg);
    } finally {
      if (triggerEl && triggerEl.tagName === 'A') {
        triggerEl.removeAttribute('aria-busy');
        if (originalText && triggerEl.textContent !== originalText) {
          // preserve original child markup
        }
      }
    }
  }

  function updateModeNote() {
    if (!modeNote) return;
    if (currentMode === 'demo') {
      modeNote.textContent =
        'Instant local gallery previews matched to your prompt. Download works on every image.';
    } else if (initialState.liveConfigured) {
      modeNote.textContent =
        'Generates a live image using Pollinations.ai (Flux model) with your server-side key.';
    } else {
      modeNote.textContent =
        'Add POLLINATIONS_API_KEY in Settings > Secrets to enable live generation, or use Demo Preview.';
    }
  }

  function renderActiveItem(item) {
    currentItem = item;
    if (!item) {
      canvasEmpty.classList.remove('hidden');
      canvasImage.classList.add('hidden');
      resultFooter.classList.add('hidden');
      return;
    }

    canvasEmpty.classList.add('hidden');
    canvasImage.src = item.previewDataUrl || item.imageUrl;
    canvasImage.alt = item.prompt;
    canvasImage.classList.remove('hidden');

    resultPrompt.textContent = item.prompt;
    const modeLabel = item.mode === 'live' ? 'Live AI' : 'Demo Preview';
    resultMeta.textContent = `${modeLabel} · ${item.aspectRatio} · ${formatStyleLabel(item.style)}`;

    downloadBtn.href = item.downloadUrl;
    downloadBtn.setAttribute('download', item.filename || 'image-studio.jpg');

    resultFooter.classList.remove('hidden');
  }

  function createHistoryCard(item) {
    const card = document.createElement('article');
    card.className = 'history-card';
    card.dataset.id = item.id;

    const thumbBtn = document.createElement('button');
    thumbBtn.type = 'button';
    thumbBtn.className = 'history-thumb-btn';
    thumbBtn.setAttribute('aria-label', `Preview ${item.prompt}`);
    thumbBtn.addEventListener('click', () => {
      renderActiveItem(item);
      if (promptInput) {
        promptInput.value = item.prompt;
        updateCharCount();
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    const img = document.createElement('img');
    img.className = 'history-thumb';
    img.src = item.previewDataUrl || item.imageUrl;
    img.alt = item.prompt;
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    thumbBtn.appendChild(img);

    const body = document.createElement('div');
    body.className = 'history-body';

    const promptEl = document.createElement('p');
    promptEl.className = 'history-prompt';
    promptEl.textContent = item.prompt;

    const metaEl = document.createElement('p');
    metaEl.className = 'history-meta';
    const modeLabel = item.mode === 'live' ? 'Live AI' : 'Demo Preview';
    metaEl.textContent = `${modeLabel} · ${item.aspectRatio}`;

    const actions = document.createElement('div');
    actions.className = 'history-actions';

    const dlLink = document.createElement('a');
    dlLink.className = 'history-link';
    dlLink.href = item.downloadUrl;
    dlLink.setAttribute('download', item.filename || 'image-studio.jpg');
    dlLink.textContent = 'Download';
    dlLink.addEventListener('click', (event) => {
      event.preventDefault();
      downloadVerifiedImage(item.downloadUrl, item.filename, dlLink);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'history-link history-link-danger';
    delBtn.textContent = 'Remove';
    delBtn.addEventListener('click', () => removeHistoryItem(item.id));

    actions.appendChild(dlLink);
    actions.appendChild(delBtn);

    body.appendChild(promptEl);
    body.appendChild(metaEl);
    body.appendChild(actions);

    card.appendChild(thumbBtn);
    card.appendChild(body);
    return card;
  }

  function renderHistory() {
    if (!historyGrid || !historyEmpty || !historyCount) return;
    historyCount.textContent = `${historyItems.length} ${historyItems.length === 1 ? 'image' : 'images'}`;
    historyGrid.innerHTML = '';

    if (historyItems.length === 0) {
      historyEmpty.classList.remove('hidden');
      historyGrid.classList.add('hidden');
      return;
    }

    historyEmpty.classList.add('hidden');
    historyGrid.classList.remove('hidden');
    for (const item of historyItems) {
      historyGrid.appendChild(createHistoryCard(item));
    }
  }

  async function removeHistoryItem(id) {
    try {
      const resp = await fetch(`/api/history/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { 'X-Requested-With': 'fetch' },
      });
      if (!resp.ok) {
        showToast('Could not remove item.');
        return;
      }
      historyItems = historyItems.filter((item) => item.id !== id);
      renderHistory();
      if (currentItem && currentItem.id === id) {
        renderActiveItem(historyItems[0] || null);
      }
      showToast('Removed from history.');
    } catch {
      showToast('Network error while removing item.');
    }
  }

  function updateCharCount() {
    if (!promptInput || !charCount) return;
    charCount.textContent = `${promptInput.value.length}/500`;
  }

  function setLoading(loading) {
    isGenerating = loading;
    generateBtn.disabled = loading;
    if (loading) {
      generateSpinner.classList.remove('hidden');
      generateBtnLabel.textContent = 'Generating…';
      canvasLoadingText.textContent =
        currentMode === 'live' ? 'Generating live image…' : 'Preparing preview…';
      canvasLoading.classList.remove('hidden');
    } else {
      generateSpinner.classList.add('hidden');
      generateBtnLabel.textContent = 'Generate Image';
      canvasLoading.classList.add('hidden');
    }
  }

  async function submitGenerate() {
    if (isGenerating) return;
    clearError();

    const prompt = promptInput.value.trim();
    if (!prompt) {
      showError('Please describe the image you want to create.');
      promptInput.focus();
      return;
    }

    setLoading(true);
    try {
      const resp = await fetch('/api/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        body: JSON.stringify({
          prompt,
          style: styleSelect.value,
          aspectRatio: currentAspect,
          mode: currentMode,
        }),
      });

      const data = await resp.json().catch(() => ({}));
      if (resp.status === 401) {
        window.location.href = '/login';
        return;
      }
      if (!resp.ok || !data.item) {
        showError(data.error || 'Could not generate an image right now.');
        return;
      }

      historyItems = [data.item, ...historyItems.filter((i) => i.id !== data.item.id)].slice(0, 20);
      renderActiveItem(data.item);
      renderHistory();
      showToast(data.item.mode === 'live' ? 'Live image ready.' : 'Preview image ready.');
    } catch {
      showError('Network error. Please check your connection and try again.');
    } finally {
      setLoading(false);
    }
  }

  function openModal() {
    if (!currentItem || !modalBackdrop) return;
    modalImage.src = currentItem.previewDataUrl || currentItem.imageUrl;
    modalImage.alt = currentItem.prompt;
    modalCaption.textContent = currentItem.prompt;
    modalDownload.href = currentItem.downloadUrl;
    modalDownload.setAttribute('download', currentItem.filename || 'image-studio.jpg');
    modalBackdrop.classList.remove('hidden');
  }

  function closeModal() {
    if (!modalBackdrop) return;
    modalBackdrop.classList.add('hidden');
  }

  // Event wiring
  document.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentMode = btn.dataset.mode === 'live' ? 'live' : 'demo';
      document.querySelectorAll('[data-mode]').forEach((b) => {
        const active = b.dataset.mode === currentMode;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
      clearError();
      updateModeNote();
    });
  });

  document.querySelectorAll('[data-aspect]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentAspect = btn.dataset.aspect || '1:1';
      document.querySelectorAll('[data-aspect]').forEach((b) => {
        const active = b.dataset.aspect === currentAspect;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
    });
  });

  document.querySelectorAll('[data-sample-prompt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      promptInput.value = btn.dataset.samplePrompt || '';
      updateCharCount();
      promptInput.focus();
      clearError();
    });
  });

  if (promptInput) {
    promptInput.addEventListener('input', () => {
      updateCharCount();
      clearError();
    });
    promptInput.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        submitGenerate();
      }
    });
  }

  if (form) {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      submitGenerate();
    });
  }

  if (downloadBtn) {
    downloadBtn.addEventListener('click', (event) => {
      event.preventDefault();
      if (!currentItem) {
        showError('No image is available to download yet.');
        return;
      }
      downloadVerifiedImage(currentItem.downloadUrl, currentItem.filename, downloadBtn);
    });
  }

  if (modalDownload) {
    modalDownload.addEventListener('click', (event) => {
      event.preventDefault();
      if (!currentItem) {
        showError('No image is available to download yet.');
        return;
      }
      downloadVerifiedImage(currentItem.downloadUrl, currentItem.filename, modalDownload);
    });
  }

  if (copyPromptBtn) {
    copyPromptBtn.addEventListener('click', async () => {
      if (!currentItem) return;
      try {
        await navigator.clipboard.writeText(currentItem.prompt);
        showToast('Prompt copied to clipboard.');
      } catch {
        showToast('Could not copy prompt.');
      }
    });
  }

  if (regenerateBtn) {
    regenerateBtn.addEventListener('click', () => {
      if (currentItem) {
        promptInput.value = currentItem.prompt;
        updateCharCount();
      }
      submitGenerate();
    });
  }

  if (fullsizeBtn) {
    fullsizeBtn.addEventListener('click', openModal);
  }
  if (canvasImage) {
    canvasImage.addEventListener('click', openModal);
    canvasImage.addEventListener('error', () => {
      canvasImage.classList.add('hidden');
      canvasEmpty.classList.remove('hidden');
      showError('Preview image could not be loaded. Try generating again.');
    });
  }

  if (modalCloseBtn) modalCloseBtn.addEventListener('click', closeModal);
  if (modalBackdrop) {
    modalBackdrop.addEventListener('click', (event) => {
      if (event.target === modalBackdrop) closeModal();
    });
  }
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && modalBackdrop && !modalBackdrop.classList.contains('hidden')) {
      closeModal();
    }
  });

  // Initial render
  updateCharCount();
  updateModeNote();
  renderActiveItem(currentItem);
  renderHistory();
})();

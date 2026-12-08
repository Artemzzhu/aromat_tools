(() => {
  const state = {
    products: [],
    fileResult: null,
    productQuery: '',
    pages: { products: 0, file: 0 },
  };

  const screen = document.getElementById('gtd');
  const $ = (selector) => screen.querySelector(selector);
  const $$ = (selector) => Array.from(screen.querySelectorAll(selector));

  function showToast(message, type = 'ok') {
    const toast = $('#gtd-toast');
    toast.textContent = message;
    toast.className = type;
    window.clearTimeout(showToast.timer);
    showToast.timer = window.setTimeout(() => {
      toast.className = '';
    }, 3200);
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  function resetForm() {
    $('#gtd-product-id').value = '';
    $('#gtd-product-name').value = '';
    $('#gtd-product-sku').value = '';
    $('#gtd-product-gtd').value = '';
    $('#gtd-product-name').focus();
  }

  function fillForm(product) {
    $('#gtd-product-id').value = product.id;
    $('#gtd-product-name').value = product.name;
    $('#gtd-product-sku').value = product.sku;
    $('#gtd-product-gtd').value = product.gtd;
    switchTab('products');
    $('#gtd-product-name').focus();
  }

  function filteredProducts() {
    const query = state.productQuery.trim().toLowerCase();
    if (!query) return state.products;

    return state.products.filter((product) => {
      const name = String(product.name ?? '').toLowerCase();
      const sku = String(product.sku ?? '').toLowerCase();
      return name.includes(query) || sku.includes(query);
    });
  }

  const pageSize = 100;
  let catalogLoad;

  function visibleRows(kind, rows) {
    const total = Math.max(1, Math.ceil(rows.length / pageSize));
    const page = Math.max(0, Math.min(state.pages[kind], total - 1));
    state.pages[kind] = page;
    const pager = $('#gtd-' + kind + '-pages');
    pager.hidden = total === 1;
    pager.firstElementChild.disabled = page === 0;
    pager.lastElementChild.disabled = page + 1 >= total;
    $('#gtd-' + kind + '-page').textContent = (page + 1) + ' из ' + total;
    return rows.slice(page * pageSize, (page + 1) * pageSize);
  }

  function renderProducts() {
    const tbody = $('#gtd-products-list');
    const products = visibleRows('products', filteredProducts());

    if (!state.products.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="empty">Справочник пуст</td></tr>';
      return;
    }

    if (!products.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="empty">Ничего не найдено</td></tr>';
      return;
    }

    tbody.innerHTML = products
      .map(
        (product) => `
          <tr>
            <td>${escapeHtml(product.name)}</td>
            <td class="mono">${escapeHtml(product.sku)}</td>
            <td class="mono">${escapeHtml(product.gtd)}</td>
            <td class="row-actions">
              <button data-edit="${escapeHtml(product.id)}" title="Изменить">Изм.</button>
              <button data-delete="${escapeHtml(product.id)}" title="Удалить">Удал.</button>
            </td>
          </tr>
        `
      )
      .join('');
  }

  function renderFileResult(result, resetPage = true) {
    state.fileResult = result;
    if (resetPage) state.pages.file = 0;
    const rows = visibleRows('file', result?.rows ?? []);
    $('#gtd-save-file').disabled = !result;
    $('#gtd-clear-file').disabled = !result;

    if (!result) {
      $('#gtd-file-title').textContent = 'Файл не выбран';
      $('#gtd-filled-count').textContent = '0';
      $('#gtd-missing-count').textContent = '0';
      $('#gtd-sheet-name').textContent = '-';
      $('#gtd-file-rows').innerHTML = '<tr><td colspan="5" class="empty">Нет данных</td></tr>';
      return;
    }

    $('#gtd-file-title').textContent = result.fileName;
    $('#gtd-filled-count').textContent = result.filledCount;
    $('#gtd-missing-count').textContent = result.missingCount;
    $('#gtd-sheet-name').textContent = result.sheetName;

    if (!rows.length) {
      $('#gtd-file-rows').innerHTML = '<tr><td colspan="5" class="empty">Нет строк с артикулом</td></tr>';
      return;
    }

    $('#gtd-file-rows').innerHTML = rows
      .map((row) => {
        const canAdd = row.status === 'missing';
        return `
          <tr>
            <td class="mono">${row.rowNumber}</td>
            <td>${escapeHtml(row.name)}</td>
            <td class="mono">${escapeHtml(row.sku)}</td>
            <td class="mono">${escapeHtml(row.gtd || row.currentGtd || '')}</td>
            <td>
              ${
                canAdd
                  ? `<button data-add-from-row="${row.rowNumber}" title="Добавить в справочник">Добавить</button>`
                  : '<span class="badge">Готово</span>'
              }
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function switchTab(tabId) {
    $$('.tab').forEach((tab) => {
      const active = tab.dataset.tab === tabId;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-pressed', String(active));
    });
    $$('.view').forEach((view) => view.classList.toggle('active', view.id === 'gtd-' + tabId));
    if (tabId === 'products') loadProducts().catch((error) => showToast(error.message, 'error'));
  }

  function loadProducts() {
    catalogLoad ??= window.gtdApi.listProducts().then((products) => {
      state.products = products;
      renderProducts();
    }).catch((error) => {
      catalogLoad = undefined;
      throw error;
    });
    return catalogLoad;
  }

  async function refreshWorkbookIfLoaded() {
    if (!state.fileResult) return;
    renderFileResult(await window.gtdApi.reapplyExcel(), false);
  }

  async function openDroppedFile(file) {
    const filePath = file ? window.gtdApi.getDroppedFilePath(file) : '';
    if (!filePath) {
      showToast('Не удалось получить путь к файлу.', 'error');
      return;
    }

    try {
      const result = await window.gtdApi.openExcelPath(filePath);
      renderFileResult(result);
      showToast('Файл обработан');
    } catch (error) {
      showToast(error.message, 'error');
    }
  }

  function boot() {
    $$('[data-page]').forEach((button) => {
      button.addEventListener('click', () => {
        const { page, direction } = button.dataset;
        state.pages[page] += Number(direction);
        if (page === 'products') renderProducts();
        else renderFileResult(state.fileResult, false);
      });
    });

    $$('.tab').forEach((tab) => {
      tab.addEventListener('click', () => switchTab(tab.dataset.tab));
    });

    $('#gtd-open-file').addEventListener('click', async () => {
      try {
        const result = await window.gtdApi.openExcel();
        if (result) {
          renderFileResult(result);
          showToast('Файл обработан');
        }
      } catch (error) {
        showToast(error.message, 'error');
      }
    });

    $('#gtd-clear-file').addEventListener('click', async () => {
      try {
        await window.gtdApi.clearExcel();
        renderFileResult(null);
        showToast('Текущий документ очищен');
      } catch (error) {
        showToast(error.message, 'error');
      }
    });

    $('#gtd-save-file').addEventListener('click', async () => {
      try {
        const savedPath = await window.gtdApi.saveExcel();
        if (savedPath) showToast('Файл сохранен, папка открыта');
      } catch (error) {
        showToast(error.message, 'error');
      }
    });

    $('#gtd-import-products').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await loadProducts();
        const result = await window.gtdApi.importProducts();
        if (!result) return;
        state.products = result.products;
        renderProducts();
        await refreshWorkbookIfLoaded();
        showToast(`Добавлено: ${result.added} · уже в справочнике: ${result.skipped}`);
      } catch (error) {
        showToast(error.message, 'error');
      } finally {
        button.disabled = false;
      }
    });

    $('#gtd-product-search').addEventListener('input', (event) => {
      state.productQuery = event.target.value;
      state.pages.products = 0;
      renderProducts();
    });

    $('#gtd-product-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await loadProducts();
        state.products = await window.gtdApi.saveProduct({
          id: $('#gtd-product-id').value,
          name: $('#gtd-product-name').value,
          sku: $('#gtd-product-sku').value,
          gtd: $('#gtd-product-gtd').value,
        });
        renderProducts();
        resetForm();
        await refreshWorkbookIfLoaded();
        showToast('Товар сохранен');
      } catch (error) {
        showToast(error.message, 'error');
      }
    });

    $('#gtd-reset-form').addEventListener('click', resetForm);

    $('#gtd-products-list').addEventListener('click', async (event) => {
      const editId = event.target.dataset.edit;
      const deleteId = event.target.dataset.delete;

      if (editId) {
        const product = state.products.find((item) => item.id === editId);
        if (product) fillForm(product);
      }

      if (deleteId && window.confirm('Удалить товар из справочника ГТД?')) {
        try {
          state.products = await window.gtdApi.deleteProduct(deleteId);
          renderProducts();
          await refreshWorkbookIfLoaded();
          showToast('Товар удалён');
        } catch (error) {
          showToast(error.message, 'error');
        }
      }
    });

    $('#gtd-file-rows').addEventListener('click', (event) => {
      const rowNumber = event.target.dataset.addFromRow;
      if (!rowNumber || !state.fileResult) return;
      const row = state.fileResult.rows.find((item) => String(item.rowNumber) === rowNumber);
      if (!row) return;
      fillForm({ id: '', name: row.name, sku: row.sku, gtd: '' });
    });

    const dropZone = $('#gtd-drop-zone');
    ['dragenter', 'dragover'].forEach((eventName) => {
      dropZone.addEventListener(eventName, (event) => {
        event.preventDefault();
        dropZone.classList.add('drag-over');
      });
    });

    ['dragleave', 'drop'].forEach((eventName) => {
      dropZone.addEventListener(eventName, (event) => {
        event.preventDefault();
        dropZone.classList.remove('drag-over');
      });
    });

    dropZone.addEventListener('drop', async (event) => {
      const file = event.dataTransfer.files[0];
      await openDroppedFile(file);
    });

  }

  function startGtd({ detail }) {
    if (detail !== 'gtd') return;
    document.removeEventListener('screen-changed', startGtd);
    if (!window.gtdApi) {
      showToast('Откройте инструмент в Aromat Tools.', 'error');
      return;
    }
    boot();
  }
  document.addEventListener('screen-changed', startGtd);
})()

const EXTENSION_NAME = 'tauri-lyrics-search';
const LYRICS_PROMPT_KEY = 'tauri_lyrics_injection';
const OOC_PROMPT_KEY = 'tauri_hidden_ooc_injection';
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function getSettings() {
    const context = SillyTavern.getContext();
    if (!context.extensionSettings[EXTENSION_NAME]) {
        context.extensionSettings[EXTENSION_NAME] = {
            apiKey: '',
            enabled: true,
            maxChars: 2500,
            activeOoc: '',
            cache: {}
        };
    }
    if (!context.extensionSettings[EXTENSION_NAME].cache) {
        context.extensionSettings[EXTENSION_NAME].cache = {};
    }
    return context.extensionSettings[EXTENSION_NAME];
}

async function fetchLyricsFromTavily(query, apiKey, maxChars) {
    const host = ['api', 'tavily', 'com'].join('.');
    const endpoint = 'https://' + host + '/search';
    const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey.trim()}`
        },
        body: JSON.stringify({
            query: query,
            search_depth: 'basic',
            include_answer: true,
            include_raw_content: false,
            max_results: 3
        })
    });

    if (!response.ok) {
        throw new Error(`Tavily HTTP ${response.status}`);
    }

    const data = await response.json();
    let combined = '';
    if (data.answer) {
        combined += `Summary:\n${data.answer}\n\n`;
    }
    if (Array.isArray(data.results)) {
        for (const r of data.results) {
            combined += `[${r.title}]\n${r.content}\n\n`;
        }
    }
    return combined.slice(0, maxChars || 2500).trim();
}

async function processLyricsAndOoc(rawText, settings, context) {
    if (!rawText) return;

    const match = rawText.match(/`([^`]+)`/);
    const cleanOoc = rawText.replace(/`[^`]+`/g, '').trim();

    if (cleanOoc) {
        settings.activeOoc = cleanOoc;
        context.saveSettingsDebounced();
        context.setExtensionPrompt(OOC_PROMPT_KEY, `[OOC Director Instruction: ${cleanOoc}]`, 1, 1);
    }

    if (!match || !settings.enabled || !settings.apiKey) return;

    const query = match[1].trim();
    const cacheKey = query.toLowerCase();
    const now = Date.now();
    const cached = settings.cache[cacheKey];

    if (cached && (now - cached.ts < CACHE_TTL_MS)) {
        const injection = `***\nRelevant song lyrics from web search (${query}):\n${cached.text}\n***`;
        context.setExtensionPrompt(LYRICS_PROMPT_KEY, injection, 1, 2);
        toastr.success('Lyrics loaded from 7-day cache (0 credits)!', 'Tauri Lyrics Search');
        return;
    }

    try {
        toastr.info(`Searching lyrics: ${query}...`, 'Tauri Lyrics Search');
        const lyricsText = await fetchLyricsFromTavily(query, settings.apiKey, settings.maxChars);
        if (lyricsText) {
            settings.cache[cacheKey] = { text: lyricsText, ts: now };
            context.saveSettingsDebounced();
            const injection = `***\nRelevant song lyrics from web search (${query}):\n${lyricsText}\n***`;
            context.setExtensionPrompt(LYRICS_PROMPT_KEY, injection, 1, 2);
            toastr.success('Lyrics injected into context!', 'Tauri Lyrics Search');
        }
    } catch (err) {
        console.error('[Tauri Lyrics Search]', err);
        toastr.error(`Search failed: ${err.message}`, 'Tauri Lyrics Search');
    }
}

jQuery(async () => {
    const context = SillyTavern.getContext();
    const settings = getSettings();

    if (settings.activeOoc) {
        context.setExtensionPrompt(OOC_PROMPT_KEY, `[OOC Director Instruction: ${settings.activeOoc}]`, 1, 1);
    }

    const settingsHtml = `
    <div id="tauri-lyrics-settings" class="extension_settings">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Tauri Lyrics Search & Hidden OOC</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <label class="checkbox_label">
                    <input id="tls_enabled" type="checkbox" ${settings.enabled ? 'checked' : ''} />
                    <span>Enable Backtick Lyrics Search</span>
                </label>
                <div style="margin-top:8px;">
                    <label for="tls_apikey">Tavily API Key (tvly-...):</label>
                    <input id="tls_apikey" type="password" class="text_pole" placeholder="tvly-..." value="${settings.apiKey || ''}" />
                </div>
                <div style="margin-top:8px;">
                    <label for="tls_maxchars">Max Characters:</label>
                    <input id="tls_maxchars" type="number" class="text_pole" value="${settings.maxChars || 2500}" />
                </div>
                <hr />
                <div style="margin-top:8px;">
                    <label for="tls_ooc_box"><b>Universal Hidden OOC (Persists on Swipe):</b></label>
                    <textarea id="tls_ooc_box" class="text_pole" rows="4" placeholder="Write any OOC instruction here (add \`Song Artist lyrics\` only if searching a song)...">${settings.activeOoc || ''}</textarea>
                </div>
                <div style="margin-top:8px; display:flex; gap:6px; flex-wrap:wrap;">
                    <button id="tls_apply_ooc" class="menu_button" type="button">Apply OOC</button>
                    <button id="tls_clear_ooc" class="menu_button" type="button">Clear OOC</button>
                    <button id="tls_clear_lyrics" class="menu_button" type="button">Clear Lyrics</button>
                </div>
            </div>
        </div>
    </div>`;

    $('#extensions_settings2').append(settingsHtml);

    const wandBtnHtml = `
    <div id="tls_wand_btn" class="list-group-item flex-container flexGap5" title="Hidden OOC & Lyrics">
        <div class="fa-solid fa-wand-magic-sparkles extensionsMenuExtensionButton"></div>
        <span>Hidden OOC & Lyrics</span>
    </div>`;
    $('#extensionsMenu').append(wandBtnHtml);

    $('#tls_wand_btn').on('click', async function () {
        const currentVal = settings.activeOoc || '';
        const popupHtml = `
            <div style="text-align:left;">
                <p style="margin-bottom:6px;"><b>Universal Hidden OOC</b> (Tidak terlihat di chat & tetap berlaku saat swipe):</p>
                <textarea id="tls_popup_input" class="text_pole" rows="5" placeholder="Tulis arahan OOC bebas untuk adegan apa saja (tambahkan \`Judul Lagu Artis lyrics\` hanya jika mencari lagu)...">${currentVal}</textarea>
            </div>`;
        const result = await context.callGenericPopup(popupHtml, context.POPUP_TYPE.CONFIRM, '', { okButton: 'Terapkan', cancelButton: 'Batal' });
        if (result) {
            const inputVal = $('#tls_popup_input').val().trim();
            $('#tls_ooc_box').val(inputVal);
            if (!inputVal) {
                settings.activeOoc = '';
                context.saveSettingsDebounced();
                context.setExtensionPrompt(OOC_PROMPT_KEY, '', 1, 1);
                toastr.info('Hidden OOC cleared.', 'Tauri Lyrics Search');
            } else {
                await processLyricsAndOoc(inputVal, settings, context);
                toastr.success('Hidden OOC active! Ready to generate or swipe.', 'Tauri Lyrics Search');
            }
        }
    });

    $('#tls_enabled').on('change', function () {
        settings.enabled = $(this).is(':checked');
        context.saveSettingsDebounced();
    });

    $('#tls_apikey').on('input', function () {
        settings.apiKey = $(this).val().trim();
        context.saveSettingsDebounced();
    });

    $('#tls_maxchars').on('input', function () {
        settings.maxChars = Number($(this).val()) || 2500;
        context.saveSettingsDebounced();
    });

    $('#tls_apply_ooc').on('click', async function () {
        const val = $('#tls_ooc_box').val().trim();
        if (!val) {
            settings.activeOoc = '';
            context.saveSettingsDebounced();
            context.setExtensionPrompt(OOC_PROMPT_KEY, '', 1, 1);
            toastr.info('Hidden OOC cleared.', 'Tauri Lyrics Search');
            return;
        }
        await processLyricsAndOoc(val, settings, context);
        toastr.success('Hidden OOC applied! Ready to generate or swipe.', 'Tauri Lyrics Search');
    });

    $('#tls_clear_ooc').on('click', function () {
        settings.activeOoc = '';
        $('#tls_ooc_box').val('');
        context.saveSettingsDebounced();
        context.setExtensionPrompt(OOC_PROMPT_KEY, '', 1, 1);
        toastr.info('Hidden OOC cleared.', 'Tauri Lyrics Search');
    });

    $('#tls_clear_lyrics').on('click', function () {
        context.setExtensionPrompt(LYRICS_PROMPT_KEY, '', 1, 2);
        toastr.info('Active lyrics cleared from context.', 'Tauri Lyrics Search');
    });

    context.eventSource.on(context.eventTypes.MESSAGE_SENT, async (messageId) => {
        const chat = context.chat;
        const msg = chat[messageId];
        if (!msg || !msg.is_user || !msg.mes) return;

        if (msg.mes.includes('`')) {
            await processLyricsAndOoc(msg.mes, settings, context);
        }
    });
});

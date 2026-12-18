// Browser half of dsh-im-connect. Two surfaces:
//
// 1. The row configuration page the Plugins page renders for this bundle's
//    row ("配置" on IM 连接), registered under plugins.row.config.
// 2. A left-sidebar panel ("IM 连接" icon): bridge status, the app
//    credentials (appId/appSecret through the shared configForms service),
//    and the chat→dsh session mappings read from the plugin's own authorized
//    HTTP API (/im-connect/api, served by the Host half).
//
// Plain JS in the client module-table format: no JSX, no value imports of
// other client packages; React comes from the browser module table.
window.__ModuleLoader__.load({
  id: 'dsh-im-connect',
  factory(require) {
    const React = require('react');
    const { useState, useEffect, useRef, useCallback } = React;
    const h = React.createElement;

    /** The profile entry id this page edits — also the settings namespace. */
    const NS = 'im-connect';
    /** Dictionary namespace owned by this client module. */
    const LOCALE_NS = 'plugins.im-connect';
    /** The plugins.row.config key this page registers under (bundle#row). */
    const ROW_KEY = 'dsh-im-connect#im-connect';
    /** Sidebar panel id — shared by the `main` panel entry and its icon. */
    const PANEL_KEY = 'im-connect';
    /** The Host half's management API (same-origin, cookie-authenticated). */
    const API_BASE = '/im-connect/api';

    const DICTS = {
      en: {
        summary: 'Configure the Feishu app credentials, the headless dsh invocation, and bridge behavior. Edits apply live.',
        loading: 'Loading configuration…',
        unavailable: 'This plugin exposes no editable configuration.',
        readOnly: 'The profile configuration is read-only for this client.',
        sectionFeishu: 'Feishu app credentials',
        sectionDsh: 'Headless dsh invocation',
        sectionBridge: 'Bridge behavior',
        appId: 'App ID',
        appSecret: 'App Secret',
        encryptKey: 'Encrypt Key (optional)',
        verificationToken: 'Verification Token (optional)',
        binPath: 'dsh binary',
        profile: 'Profile',
        patchFile: 'Patch file',
        workspace: 'Workspace',
        model: 'Default model',
        modelProvider: 'Model provider',
        models: 'Available models',
        timeoutMinutes: 'Timeout (minutes)',
        permissionMode: 'Permission mode',
        approvalPolicy: 'Approval policy',
        showThinking: 'Show thinking in the card',
        streamThrottleMs: 'Card throttle (ms)',
        ackText: 'Acknowledgement text',
        errorText: 'Error prefix',
        allowChatIds: 'Allowed chats',
        allowSenderIds: 'Allowed senders',
        secretPlaceholder: 'Leave empty to keep the stored value',
        configured: 'Configured',
        notConfigured: 'Not configured',
        arrayPlaceholder: 'Comma-separated; empty clears the list',
        saved: 'Saved',
        saveFailed: 'Save failed — the change was refused',
        notifyArm: 'Notify me when this reply completes (Weixin first, Feishu fallback)',
        notifyArmed: 'Notification armed — you will be pinged when this reply completes',
        notifySent: 'Notification sent',
        notifyFailedBell: 'Notification failed — see the plugin log',
        notifyFailed: 'Could not set the notification',
        panelLabel: 'IM Connect',
        panelSummary: 'Feishu and WeChat bridge status, app credentials, and the chat→session mappings.',
        sectionWeixin: 'WeChat (iLink)',
        weixinIntro: 'Scan the QR with WeChat to link a bot. Independent of the Feishu bridge — either or both may be active.',
        weixinState: 'Status',
        weixinActive: 'Connected',
        weixinLinked: 'Linked — not running',
        weixinUnlinked: 'Not linked',
        weixinScan: 'Scan to link',
        weixinLoggingIn: 'Waiting for scan…',
        weixinDisconnect: 'Disconnect',
        confirmWeixinDisconnect: 'Disconnect and unlink?',
        weixinQrHint: 'Open WeChat → Scan, then authorize this bot on your phone.',
        weixinScanStarted: 'QR ready — scan it with WeChat.',
        weixinDisconnected: 'WeChat disconnected and unlinked.',
        weixinBotId: 'Bot ID',
        weixinUserId: 'WeChat user',
        weixinLinkedAt: 'Linked at',
        statusActive: 'Bridge active',
        statusNeedsCreds: 'Credentials missing',
        statusInactive: 'Bridge inactive',
        statusUnknown: 'Bridge status unknown',
        credsHint: 'Edits apply live — the bridge reconnects within seconds.',
        edit: 'Edit',
        saveAction: 'Save',
        cancel: 'Cancel',
        newSecretPlaceholder: 'Enter a new App Secret — leave empty to keep the current one',
        sectionSessions: 'Session mappings',
        sessionsIntro: 'Each Feishu chat resumes one dsh session. Resetting a chat starts a fresh session on its next message.',
        refresh: 'Refresh',
        reset: 'Reset',
        confirmReset: 'Confirm reset?',
        resetAll: 'Reset all',
        confirmResetAll: 'Confirm reset all?',
        open: 'Open',
        openArchived: 'Archived',
        openUnavailable: 'Not in this workspace',
        emptySessions: 'No mappings yet — message the bot in Feishu and they appear here.',
        storePathLabel: 'Store',
        sessionCleared: 'Mapping reset — the next message opens a fresh session',
        mappingGone: 'Mapping already gone — list refreshed',
        sessionsCleared: 'Reset {n} mapping(s)',
        nothingToReset: 'Nothing to reset',
        sessionColumn: 'dsh session',
        mappingCount: '{n} mapping(s)',
        actionFailed: 'The operation failed',
        fetchFailed: 'Cannot reach the bridge API — is the plugin running?',
        unauthorized: 'Unauthorized — reload the page to sign in again',
        justNow: 'just now',
        minutesAgo: '{n} min ago',
        hoursAgo: '{n} h ago',
        daysAgo: '{n} d ago',
      },
      zh: {
        summary: '配置飞书应用凭证、headless dsh 调用方式与桥接行为，保存后即时生效。',
        loading: '正在加载配置…',
        unavailable: '该插件没有可编辑的配置。',
        readOnly: '当前客户端对该 profile 配置只读。',
        sectionFeishu: '飞书应用凭证',
        sectionDsh: 'Headless dsh 调用',
        sectionBridge: '桥接行为',
        appId: 'App ID',
        appSecret: 'App Secret',
        encryptKey: 'Encrypt Key（可选）',
        verificationToken: 'Verification Token（可选）',
        binPath: 'dsh 可执行文件',
        profile: 'Profile',
        patchFile: 'Patch 文件',
        workspace: '工作目录',
        model: '默认模型',
        modelProvider: '模型提供方',
        models: '可选模型',
        timeoutMinutes: '超时（分钟）',
        permissionMode: '权限模式',
        approvalPolicy: '审批策略',
        showThinking: '卡片展示思考过程',
        streamThrottleMs: '卡片刷新节流（ms）',
        ackText: '确认文案',
        errorText: '错误前缀',
        allowChatIds: '允许的聊天',
        allowSenderIds: '允许的发送者',
        secretPlaceholder: '留空表示保持已存值',
        configured: '已配置',
        notConfigured: '未配置',
        arrayPlaceholder: '逗号分隔；留空清空列表',
        saved: '已保存',
        saveFailed: '保存失败——修改被拒绝',
        notifyArm: '回复完成后通知我（微信优先，飞书备用）',
        notifyArmed: '已开启通知——回复完成后会推送给你',
        notifySent: '通知已发送',
        notifyFailedBell: '通知发送失败——详见插件日志',
        notifyFailed: '通知设置失败',
        panelLabel: 'IM 连接',
        panelSummary: '飞书与微信桥接状态、应用凭证，以及聊天与 dsh 会话的映射管理。',
        sectionWeixin: '微信接入（iLink）',
        weixinIntro: '用微信扫码即可绑定机器人；与飞书桥接相互独立，可单独或同时启用。',
        weixinState: '状态',
        weixinActive: '已连接',
        weixinLinked: '已绑定（未运行）',
        weixinUnlinked: '未绑定',
        weixinScan: '扫码接入',
        weixinLoggingIn: '等待扫码…',
        weixinDisconnect: '断开连接',
        confirmWeixinDisconnect: '断开并解绑？',
        weixinQrHint: '打开微信「扫一扫」，扫描上方二维码并在手机上完成授权。',
        weixinScanStarted: '二维码已生成，请用微信扫码。',
        weixinDisconnected: '已断开并解绑微信。',
        weixinBotId: '机器人 ID',
        weixinUserId: '微信用户',
        weixinLinkedAt: '绑定时间',
        statusActive: '桥接运行中',
        statusNeedsCreds: '待填写凭证',
        statusInactive: '桥接未运行',
        statusUnknown: '状态未知',
        credsHint: '保存即时生效，凭证变化后桥接会在几秒内自动重连。',
        edit: '修改',
        saveAction: '保存',
        cancel: '取消',
        newSecretPlaceholder: '输入新的 App Secret，留空保持不变',
        sectionSessions: '会话映射',
        sessionsIntro: '每个飞书聊天对应一个可续接的 dsh 会话；重置后，该聊天的下一条消息将开启全新会话。',
        refresh: '刷新',
        reset: '重置',
        confirmReset: '确认重置？',
        resetAll: '全部重置',
        confirmResetAll: '确认全部重置？',
        open: '打开',
        openArchived: '已归档',
        openUnavailable: '不在当前工作区',
        emptySessions: '暂无会话映射——在飞书给机器人发消息后出现在这里。',
        storePathLabel: '存储',
        sessionCleared: '已重置该聊天——下一条消息将开启新会话',
        mappingGone: '该映射已不存在——列表已刷新',
        sessionsCleared: '已重置 {n} 个映射',
        nothingToReset: '没有可重置的映射',
        sessionColumn: 'dsh 会话',
        mappingCount: '{n} 条映射',
        actionFailed: '操作失败',
        fetchFailed: '无法读取桥接状态——插件可能未运行。',
        unauthorized: '未授权——请刷新页面重新登录',
        justNow: '刚刚',
        minutesAgo: '{n} 分钟前',
        hoursAgo: '{n} 小时前',
        daysAgo: '{n} 天前',
      },
    };

    // Minimal layout styles; colors inherit the host theme, surfaces and
    // accents use the host theme tokens.
    const styles = {
      card: { display: 'flex', flexDirection: 'column', gap: 20, maxWidth: 560, fontSize: 13 },
      section: { display: 'flex', flexDirection: 'column', gap: 10 },
      sectionTitle: { fontSize: 12, fontWeight: 600, letterSpacing: '0.02em', opacity: 0.7, margin: 0 },
      row: { display: 'flex', alignItems: 'center', gap: 8 },
      label: { flex: '0 0 150px', opacity: 0.85, overflowWrap: 'anywhere' },
      input: { flex: 1, minWidth: 0, padding: '5px 8px', fontSize: 13 },
      checkRow: { display: 'flex', alignItems: 'center', gap: 8 },
      badge: { fontSize: 11, opacity: 0.65, marginLeft: 6, whiteSpace: 'nowrap' },
      note: { fontSize: 12, margin: 0 },
      hint: { fontSize: 12, opacity: 0.6, margin: 0 },

      // Sidebar management panel — the automation-tasks page's language:
      // full-height page, one centered 960px column, flat hover rows,
      // notice surfaces, capsule controls, theme-token ink throughout.
      page: {
        height: '100%', minWidth: 0, overflowY: 'auto', scrollbarGutter: 'stable',
        background: 'var(--dsw-alias-bg-base)', color: 'var(--dsw-alias-label-primary)',
        fontSize: 14, lineHeight: 1.6,
      },
      // Top inset lives on the heading row (frame-clearance aware via
      // PANEL_CSS), matching the automation-tasks page's rhythm exactly.
      column: { maxWidth: 960, margin: '0 auto', padding: '0 clamp(24px, 4vw, 48px) 48px' },
      heading: {
        display: 'flex', flexWrap: 'wrap', alignItems: 'center',
        justifyContent: 'space-between', gap: 16, marginBottom: 24,
      },
      headingTitle: { margin: 0, fontSize: 20, lineHeight: '28px', fontWeight: 500 },
      headingMeta: { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' },
      intro: { margin: '0 0 24px', color: 'var(--dsw-alias-label-secondary)', fontSize: 13, lineHeight: '21px' },
      section: { marginBottom: 32 },
      sectionHead: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 },
      sectionTitle: { margin: 0, fontSize: 14, fontWeight: 500, lineHeight: '23px' },
      sectionMeta: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 13, margin: 0 },
      spacer: { flex: 1 },
      pill: {
        display: 'inline-flex', alignItems: 'center', gap: 7, height: 28, padding: '0 12px',
        borderRadius: 14, border: '0.5px solid var(--dsw-alias-border-l2)', fontSize: 13,
        whiteSpace: 'nowrap',
      },
      dot: { width: 8, height: 8, borderRadius: '50%', flex: 'none' },
      dotOk: { background: 'var(--dsw-alias-state-success-primary)' },
      dotWarn: { background: 'var(--dsw-alias-state-warn-primary)' },
      dotBad: { background: 'var(--dsw-alias-state-error-primary)' },
      dotIdle: { background: 'var(--dsw-alias-state-idle-primary)' },
      surface: { borderRadius: 10, background: 'var(--dsw-specific-sidebar-fill)', padding: '4px 16px' },
      credRow: { display: 'flex', alignItems: 'center', gap: 12, padding: '12px 0' },
      credLabel: { flex: '0 0 110px', color: 'var(--dsw-alias-label-secondary)', fontSize: 13 },
      credInput: {
        flex: 1, minWidth: 0, height: 32, padding: '0 10px', fontSize: 13,
        borderRadius: 10, border: '0.5px solid var(--dsw-alias-border-l3)',
        background: 'var(--dsw-alias-bg-base)', color: 'inherit',
      },
      valueText: {
        flex: 1, minWidth: 0, fontSize: 13, lineHeight: '22px', overflowWrap: 'anywhere', wordBreak: 'break-all',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      },
      valueOff: { flex: 1, minWidth: 0, fontSize: 13, lineHeight: '22px', color: 'var(--dsw-alias-label-tertiary)' },
      hint: { fontSize: 12, lineHeight: '20px', color: 'var(--dsw-alias-label-tertiary)', margin: 0 },
      notice: {
        display: 'flex', alignItems: 'flex-start', gap: 9, margin: '0 0 14px',
        padding: '12px 14px', borderRadius: 10, background: 'var(--dsw-specific-sidebar-fill)',
        fontSize: 12, lineHeight: '20px', overflowWrap: 'anywhere',
      },
      noticeError: { color: 'var(--dsw-alias-state-error-primary)' },
      note: { fontSize: 12, lineHeight: '20px', margin: 0, color: 'var(--dsw-alias-label-tertiary)' },
      noteBad: { color: 'var(--dsw-alias-state-error-primary)' },
      button: {
        height: 28, padding: '0 10px', fontSize: 13, lineHeight: '20px', borderRadius: 14,
        border: '0.5px solid var(--dsw-alias-border-l3)', background: 'transparent',
        color: 'var(--dsw-alias-label-primary)', cursor: 'pointer', whiteSpace: 'nowrap',
      },
      sessionRow: {
        display: 'flex', alignItems: 'center', gap: 12, width: '100%',
        padding: '9px 10px', borderRadius: 12,
      },
      rowGlyph: { flex: 'none', display: 'flex', color: 'var(--dsw-alias-label-tertiary)', marginTop: 2 },
      rowContent: { display: 'flex', flex: 1, flexDirection: 'column', minWidth: 0 },
      rowTitle: {
        fontWeight: 500, lineHeight: '23px', overflow: 'hidden',
        textOverflow: 'ellipsis', whiteSpace: 'nowrap',
      },
      rowSummary: {
        marginTop: 2, color: 'var(--dsw-alias-label-tertiary)', fontSize: 13,
        lineHeight: '21px', overflowWrap: 'anywhere', display: 'flex', flexWrap: 'wrap', gap: '0 6px',
      },
      rowActions: { display: 'flex', gap: 8, flex: 'none' },
      mono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 12 },
      qrBox: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, padding: '16px 0 4px' },
      qrImg: { width: 220, height: 220, borderRadius: 10, background: '#fff', padding: 8, display: 'block' },
      connectedRow: { display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--dsw-alias-state-success-primary)' },
      identity: { display: 'flex', flexDirection: 'column', gap: 2, padding: '0 0 12px' },
      empty: {
        display: 'flex', flexDirection: 'column', alignItems: 'center',
        padding: '48px 20px', textAlign: 'center', color: 'var(--dsw-alias-label-tertiary)', fontSize: 14,
      },
      emptyGlyph: { marginBottom: 12, color: 'var(--dsw-alias-label-caption)' },
    };

    /** Subscribe a component to one HostObservable snapshot source. */
    function useSnapshot(source) {
      const [snap, setSnap] = useState(source.getSnapshot());
      useEffect(() => source.subscribe(() => setSnap(source.getSnapshot())), [source]);
      return snap;
    }

    function readPath(value, path) {
      return path.reduce((node, key) => (node !== null && typeof node === 'object' ? node[key] : undefined), value);
    }

    /** Text / secret input: local draft, commit on blur or Enter; empty commits unset. */
    function TextField(props) {
      const { label, path, value, onCommit, secret, placeholder, badge } = props;
      const [draft, setDraft] = useState(value === undefined || value === null ? '' : String(value));
      useEffect(() => { setDraft(value === undefined || value === null ? '' : String(value)); }, [value]);
      const commit = () => {
        const trimmed = draft.trim();
        const current = value === undefined || value === null ? '' : String(value);
        if (trimmed === current) return;
        onCommit(path, trimmed === '' ? undefined : trimmed);
      };
      return h('label', { style: styles.row },
        h('span', { style: styles.label }, label),
        h('input', {
          type: secret === true ? 'password' : 'text',
          value: draft,
          placeholder,
          style: styles.input,
          onChange: (e) => setDraft(e.target.value),
          onBlur: commit,
          onKeyDown: (e) => { if (e.key === 'Enter') e.target.blur(); },
        }),
        badge,
      );
    }

    /** Number input: commit parsed value; invalid or empty input commits unset. */
    function NumberField(props) {
      const { label, path, value, onCommit } = props;
      const [draft, setDraft] = useState(value === undefined || value === null ? '' : String(value));
      useEffect(() => { setDraft(value === undefined || value === null ? '' : String(value)); }, [value]);
      const commit = () => {
        const trimmed = draft.trim();
        const current = value === undefined || value === null ? '' : String(value);
        if (trimmed === current) return;
        if (trimmed === '' || !/^-?\d+$/.test(trimmed)) { onCommit(path, undefined); return; }
        onCommit(path, Number(trimmed));
      };
      return h('label', { style: styles.row },
        h('span', { style: styles.label }, label),
        h('input', {
          type: 'text', inputMode: 'numeric', value: draft, style: styles.input,
          onChange: (e) => setDraft(e.target.value),
          onBlur: commit,
          onKeyDown: (e) => { if (e.key === 'Enter') e.target.blur(); },
        }),
      );
    }

    /** Checkbox: commits immediately. */
    function CheckField(props) {
      const { label, path, value, onCommit } = props;
      return h('label', { style: styles.checkRow },
        h('input', {
          type: 'checkbox', checked: value === true,
          onChange: (e) => onCommit(path, e.target.checked === true),
        }),
        h('span', { style: styles.label }, label),
      );
    }

    /** Comma-separated list input: commits an array of trimmed entries. */
    function ListField(props) {
      const { label, path, value, onCommit, placeholder } = props;
      const [draft, setDraft] = useState(Array.isArray(value) ? value.join(', ') : '');
      useEffect(() => { setDraft(Array.isArray(value) ? value.join(', ') : ''); }, [value]);
      const commit = () => {
        const entries = draft.split(/[,\n]/).map((s) => s.trim()).filter((s) => s.length > 0);
        if (entries.length === 0 && !Array.isArray(value)) return;
        if (entries.length === 0) { onCommit(path, undefined); return; }
        if (Array.isArray(value) && entries.join(',') === value.join(',')) return;
        onCommit(path, entries);
      };
      return h('label', { style: styles.row },
        h('span', { style: styles.label }, label),
        h('input', {
          type: 'text', value: draft, placeholder, style: styles.input,
          onChange: (e) => setDraft(e.target.value),
          onBlur: commit,
          onKeyDown: (e) => { if (e.key === 'Enter') e.target.blur(); },
        }),
      );
    }

    function makeCard(form, describeFace, boundT) {
      return function FeishuConfigCard(props) {
        const tt = typeof props?.t === 'function' ? props.t : boundT;
        const snap = useSnapshot(form);
        const mirror = useSnapshot(describeFace);
        const [note, setNote] = useState(null);

        // Which schema-declared secret slots currently hold a value.
        const secretState = {};
        const nsView = mirror?.view?.namespaces?.find((v) => v && v.ns === NS);
        if (Array.isArray(nsView?.secrets)) {
          for (const s of nsView.secrets) {
            if (Array.isArray(s?.path)) secretState[s.path.join('.')] = s.set === true;
          }
        }

        const commit = async (path, value) => {
          try {
            const ok = await form.mutate([value === undefined
              ? { op: 'unset', path }
              : { op: 'set', path, value }]);
            setNote({ ok: ok === true, at: Date.now() });
          } catch {
            setNote({ ok: false, at: Date.now() });
          }
        };

        useEffect(() => {
          if (note === null) return;
          const timer = setTimeout(() => setNote(null), 3000);
          return () => clearTimeout(timer);
        }, [note]);

        if (props?.view === 'summary') return h('span', null, tt('summary'));
        if (snap.status === 'unavailable') return h('p', { style: styles.hint }, tt('unavailable'));
        if (snap.status !== 'ready') return h('p', { style: styles.hint }, tt('loading'));
        if (snap.writable !== true) return h('p', { style: styles.hint }, tt('readOnly'));

        const get = (path) => readPath(snap.value, path);
        const badge = (path) => h('span', { style: styles.badge },
          secretState[path.join('.')] === true ? tt('configured') : tt('notConfigured'));
        const text = (key, path, extra) => TextField({
          label: tt(key), path, value: get(path), onCommit: commit, ...extra,
        });

        return h('div', { style: styles.card },
          h('p', { style: styles.hint }, tt('summary')),

          h('section', { style: styles.section },
            h('p', { style: styles.sectionTitle }, tt('sectionFeishu')),
            text('appId', ['feishu', 'appId'], { secret: true, badge: badge(['feishu', 'appId']) }),
            text('appSecret', ['feishu', 'appSecret'], { secret: true, placeholder: tt('secretPlaceholder'), badge: badge(['feishu', 'appSecret']) }),
            text('encryptKey', ['feishu', 'encryptKey'], { secret: true, placeholder: tt('secretPlaceholder'), badge: badge(['feishu', 'encryptKey']) }),
            text('verificationToken', ['feishu', 'verificationToken'], { secret: true, placeholder: tt('secretPlaceholder'), badge: badge(['feishu', 'verificationToken']) }),
          ),

          h('section', { style: styles.section },
            h('p', { style: styles.sectionTitle }, tt('sectionDsh')),
            text('binPath', ['dsh', 'binPath']),
            text('profile', ['dsh', 'profile']),
            text('patchFile', ['dsh', 'patchFile']),
            text('workspace', ['dsh', 'workspace']),
            text('model', ['dsh', 'model'], { placeholder: 'e.g. deepseek-flash-latest' }),
            text('modelProvider', ['dsh', 'modelProvider'], { placeholder: 'sf-llm' }),
            ListField({ label: tt('models'), path: ['dsh', 'models'], value: get(['dsh', 'models']), onCommit: commit, placeholder: tt('arrayPlaceholder') }),
            NumberField({ label: tt('timeoutMinutes'), path: ['dsh', 'timeoutMinutes'], value: get(['dsh', 'timeoutMinutes']), onCommit: commit }),
            text('permissionMode', ['dsh', 'permissionMode'], { placeholder: 'read-only / workspace-write / danger-full-access' }),
            text('approvalPolicy', ['dsh', 'approvalPolicy'], { placeholder: 'ask / never' }),
          ),

          h('section', { style: styles.section },
            h('p', { style: styles.sectionTitle }, tt('sectionBridge')),
            CheckField({ label: tt('showThinking'), path: ['bridge', 'showThinking'], value: get(['bridge', 'showThinking']), onCommit: commit }),
            NumberField({ label: tt('streamThrottleMs'), path: ['bridge', 'streamThrottleMs'], value: get(['bridge', 'streamThrottleMs']), onCommit: commit }),
            text('ackText', ['bridge', 'ackText']),
            text('errorText', ['bridge', 'errorText']),
            ListField({ label: tt('allowChatIds'), path: ['bridge', 'allowChatIds'], value: get(['bridge', 'allowChatIds']), onCommit: commit, placeholder: tt('arrayPlaceholder') }),
            ListField({ label: tt('allowSenderIds'), path: ['bridge', 'allowSenderIds'], value: get(['bridge', 'allowSenderIds']), onCommit: commit, placeholder: tt('arrayPlaceholder') }),
          ),

          note !== null ? h('p', { style: { ...styles.note, opacity: note.ok ? 0.7 : 1 } },
            note.ok ? tt('saved') : tt('saveFailed')) : null,
        );
      };
    }

    /** The sidebar's panel icon: an original chat-bubble-and-bolt glyph in currentColor. */
    function FeishuPanelIcon(props) {
      const size = typeof props?.size === 'number' ? props.size : 18;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        'aria-hidden': 'true', style: { display: 'block' },
      },
        h('path', {
          d: 'M20.5 11.3a7.7 7.7 0 0 1-7.7 7.4H7.2L3.5 22V11.3a7.7 7.7 0 0 1 7.7-7.7h1.6a7.7 7.7 0 0 1 7.7 7.7Z',
          stroke: 'currentColor', strokeWidth: 1.6, strokeLinejoin: 'round',
        }),
        h('path', { d: 'M13.4 6.6l-3.6 5h2.6l-1.6 4.6 4.3-5.6h-2.5l1.8-4Z', fill: 'currentColor' }),
      );
    }

    /** A "connected" glyph: a filled circle with a check mark in currentColor. */
    function ConnectedIcon(props) {
      const size = typeof props?.size === 'number' ? props.size : 14;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true', style: { display: 'block', flex: 'none' },
      },
        h('circle', { cx: 12, cy: 12, r: 10, fill: 'currentColor' }),
        h('path', {
          d: 'M7.5 12.4l3 3 6-6.4', fill: 'none',
          stroke: 'var(--dsw-alias-bg-base)', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      );
    }

    /**
     * Scoped interaction states (hover/focus) for the panel — inline styles
     * cannot express them. Rendered inside the component, so unmounting
     * removes it. Only --dsw-alias-* tokens, per the host-page convention.
     */
    const PANEL_CSS = `
.dsh-im-panel .f-heading { padding-top: calc(28px + var(--dsh-frame-top-clearance, 0px)); }
.dsh-im-panel .f-row:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dsh-im-panel .f-btn:hover { background: var(--dsw-alias-interactive-bg-hover); border-color: var(--dsw-alias-border-l2); }
.dsh-im-panel .f-btn:disabled { opacity: 0.45; cursor: default; }
.dsh-im-panel .f-btn:disabled:hover { background: transparent; border-color: var(--dsw-alias-border-l3); }
.dsh-im-panel .f-btn-danger {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
}
.dsh-im-panel .f-input:focus { outline: none; border-color: var(--dsw-alias-state-business-primary); }
.dsh-im-panel .f-input::placeholder { color: var(--dsw-alias-label-caption); }
`;

    /** Destructive action with an inline two-step confirm; re-arms itself after a pause. */
    function DangerButton(props) {
      const { label, confirmLabel, onConfirm, disabled } = props;
      const [armed, setArmed] = useState(false);
      useEffect(() => {
        if (!armed) return;
        const timer = setTimeout(() => setArmed(false), 3500);
        return () => clearTimeout(timer);
      }, [armed]);
      return h('button', {
        className: armed ? 'f-btn f-btn-danger' : 'f-btn',
        disabled,
        onClick: () => { if (armed) { setArmed(false); onConfirm(); } else setArmed(true); },
      }, armed ? confirmLabel : label);
    }

    /** Relative "updated" label for one mapping. */
    function relativeTime(ms, tt) {
      const value = typeof ms === 'number' && Number.isFinite(ms) ? ms : NaN;
      if (Number.isNaN(value)) return '';
      const diff = Math.max(0, Date.now() - value);
      if (diff < 60_000) return tt('justNow');
      if (diff < 3_600_000) return tt('minutesAgo').replace('{n}', String(Math.floor(diff / 60_000)));
      if (diff < 86_400_000) return tt('hoursAgo').replace('{n}', String(Math.floor(diff / 3_600_000)));
      if (diff < 30 * 86_400_000) return tt('daysAgo').replace('{n}', String(Math.floor(diff / 86_400_000)));
      return new Date(value).toLocaleDateString(); // short form keeps the fixed-width time cell intact
    }

    function shortSessionId(sid) {
      const text = typeof sid === 'string' ? sid : String(sid ?? '');
      return text.length > 18 ? `${text.slice(0, 10)}…${text.slice(-6)}` : text;
    }

    /**
     * One credential row: label + write-only secret input + presence badge.
     * Secret values are never echoed back by the platform; the badge (fed
     * from the Host's cross-layer presence fact) is the configured state.
     */
    function CredField(props) {
      const { label, path, value, isSet, configuredText, notConfiguredText, placeholder, onCommit } = props;
      const [draft, setDraft] = useState(value === undefined || value === null ? '' : String(value));
      useEffect(() => { setDraft(value === undefined || value === null ? '' : String(value)); }, [value]);
      const submit = () => {
        const trimmed = draft.trim();
        const current = value === undefined || value === null ? '' : String(value);
        if (trimmed !== current) onCommit(path, trimmed === '' ? undefined : trimmed);
      };
      return h('div', { style: styles.credRow },
        h('span', { style: styles.credLabel }, label),
        h('input', {
          className: 'f-input', style: styles.credInput, type: 'password',
          value: draft, placeholder, autoComplete: 'new-password',
          onChange: (e) => setDraft(e.target.value),
          onBlur: submit,
          onKeyDown: (e) => { if (e.key === 'Enter') e.target.blur(); },
        }),
        h('p', { style: { ...styles.credBadge, ...(isSet ? styles.credBadgeOk : styles.credBadgeOff) } },
          isSet ? configuredText : notConfiguredText),
      );
    }

    /** Fixed-length mask shown for a configured secret — the length stays hidden. */
    const SECRET_MASK = '••••••••••';

    /**
     * One credential row. A configured value reads in place — the app id
     * verbatim, the secret as a fixed-length mask — and only an explicit
     * 修改 action swaps to an input, so the empty-input state can never be
     * mistaken for "not configured".
     */
    function CredField(props) {
      const {
        kind, label, isSet, display, notConfiguredText, fallbackText,
        editLabel, saveLabel, cancelLabel, secretPlaceholder, onCommit,
      } = props;
      const [editing, setEditing] = useState(false);
      const [draft, setDraft] = useState('');
      const inputRef = useRef(null);
      useEffect(() => { if (editing && inputRef.current) inputRef.current.focus(); }, [editing]);

      const submit = () => {
        const trimmed = draft.trim();
        if (kind === 'secret') {
          if (trimmed !== '') onCommit(['feishu', 'appSecret'], trimmed);
        } else if (trimmed !== (display ?? '')) {
          onCommit(['feishu', 'appId'], trimmed === '' ? undefined : trimmed);
        }
        setEditing(false);
        setDraft('');
      };
      const cancel = () => { setEditing(false); setDraft(''); };

      if (editing) {
        return h('div', { style: styles.credRow },
          h('span', { style: styles.credLabel }, label),
          h('input', {
            ref: inputRef, className: 'f-input', style: styles.credInput,
            type: kind === 'secret' ? 'password' : 'text',
            value: draft,
            placeholder: kind === 'secret' ? secretPlaceholder : (display ?? ''),
            autoComplete: 'new-password',
            onChange: (e) => setDraft(e.target.value),
            onKeyDown: (e) => {
              if (e.key === 'Enter') submit();
              else if (e.key === 'Escape') cancel();
            },
          }),
          h('button', { className: 'f-btn', style: styles.button, onClick: submit }, saveLabel),
          h('button', { className: 'f-btn', style: styles.button, onClick: cancel }, cancelLabel),
        );
      }
      return h('div', { className: 'f-row', style: styles.credRow },
        h('span', { style: styles.credLabel }, label),
        h('span', { style: isSet ? styles.valueText : styles.valueOff, title: kind === 'secret' ? undefined : display },
          isSet ? (display || fallbackText) : notConfiguredText),
        h('button', {
          className: 'f-btn', style: styles.button,
          onClick: () => { setDraft(kind === 'appId' ? (display ?? '') : ''); setEditing(true); },
        }, editLabel),
      );
    }

    /**
     * The sidebar management panel. The credentials half rides the shared
     * configForms form (same instance as the row configuration page, so both
     * surfaces stay consistent); the sessions half polls the Host half's own
     * authorized API and resets mappings through it.
     */
    function makePanel(ctx, form, describeFace, boundT) {
      return function FeishuConnectPanel(props) {
        const tt = typeof props?.t === 'function' ? props.t : boundT;
        const snap = useSnapshot(form);
        const mirror = useSnapshot(describeFace);
        const [apiState, setApiState] = useState({ phase: 'loading', data: null, error: null });
        const [note, setNote] = useState(null);

        // WeChat QR login: phase lives on the Host; we just fast-poll /state
        // while a login is in flight so the QR appears without a 5s lag.
        const wxPhaseRef = useRef('idle');
        const wxTimer = useRef(null);
        const stopWxTimer = () => {
          if (wxTimer.current) { clearTimeout(wxTimer.current); wxTimer.current = null; }
        };

        // Poll only while this panel is the active one and the page is visible;
        // the shell keeps `main` panels mounted across switches (the plugin
        // manager does the same), so an ungated timer would poll forever.
        const activeRef = useRef(true);
        useEffect(() => {
          const sync = () => {
            try {
              const info = typeof ctx.layout?.panelInfo?.getSnapshot === 'function'
                ? ctx.layout.panelInfo.getSnapshot() : null;
              activeRef.current = (info?.activePanelId ?? PANEL_KEY) === PANEL_KEY;
            } catch {
              activeRef.current = true;
            }
          };
          sync();
          const disposePanelInfo = typeof ctx.layout?.panelInfo?.subscribe === 'function'
            ? ctx.layout.panelInfo.subscribe(sync) : null;
          document.addEventListener('visibilitychange', sync);
          return () => {
            document.removeEventListener('visibilitychange', sync);
            if (typeof disposePanelInfo === 'function') disposePanelInfo();
          };
        }, []);

        // Latest-wins reads; a failed poll keeps the last snapshot, so a
        // hiccup degrades to a stale banner instead of wiping the table.
        const requestSeq = useRef(0);
        const loadRef = useRef(null);
        loadRef.current = async () => {
          if (!activeRef.current || document.hidden) return;
          const seq = ++requestSeq.current;
          try {
            const res = await fetch(`${API_BASE}/state`, { headers: { accept: 'application/json' } });
            if (seq !== requestSeq.current) return;
            if (!res.ok) {
              setApiState((prev) => ({
                phase: 'error', data: prev.data,
                error: res.status === 401 || res.status === 403 ? tt('unauthorized') : tt('fetchFailed'),
              }));
              return;
            }
            const data = await res.json();
            if (seq !== requestSeq.current) return;
            setApiState({ phase: 'ready', data, error: null });
          } catch {
            if (seq !== requestSeq.current) return;
            setApiState((prev) => ({ phase: 'error', data: prev.data, error: tt('fetchFailed') }));
          }
        };

        useEffect(() => {
          loadRef.current();
          const timer = setInterval(() => loadRef.current(), 5000);
          return () => clearInterval(timer);
        }, []);

        useEffect(() => {
          if (note === null) return;
          const timer = setTimeout(() => setNote(null), 3000);
          return () => clearTimeout(timer);
        }, [note]);

        useEffect(() => () => stopWxTimer(), []);

        const post = async (path, body) => {
          try {
            const res = await fetch(`${API_BASE}${path}`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body ?? {}),
            });
            if (res.status === 401 || res.status === 403) return { ok: false, text: tt('unauthorized') };
            if (!res.ok) return { ok: false, text: tt('actionFailed') };
            return { ok: true, data: await res.json() };
          } catch {
            return { ok: false, text: tt('actionFailed') };
          }
        };

        const clearOne = async (chatId) => {
          const out = await post('/sessions/clear', { chatId });
          setNote(out.ok
            ? { ok: true, section: 'sessions', text: out.data?.removed === false ? tt('mappingGone') : tt('sessionCleared') }
            : { ok: false, section: 'sessions', text: out.text });
          if (out.ok) loadRef.current();
        };

        const clearAll = async () => {
          const out = await post('/sessions/clear-all');
          const cleared = out.ok ? Number(out.data?.cleared ?? 0) : 0;
          setNote(out.ok
            ? { ok: true, section: 'sessions', text: cleared === 0 ? tt('nothingToReset') : tt('sessionsCleared').replace('{n}', String(cleared)) }
            : { ok: false, section: 'sessions', text: out.text });
          if (out.ok) loadRef.current();
        };

        // WeChat: start a QR login on the Host, then fast-poll /state while the
        // login is pending so the QR and "scanning" state show up promptly.
        const wxTick = () => {
          loadRef.current();
          const ph = wxPhaseRef.current;
          wxTimer.current = (ph === 'pending' || ph === 'waiting' || ph === 'scanning')
            ? setTimeout(wxTick, 1500) : null;
        };
        const startWx = async () => {
          const out = await post('/weixin/login');
          if (!out.ok) { setNote({ ok: false, section: 'weixin', text: out.text }); return; }
          setNote({ ok: true, section: 'weixin', text: tt('weixinScanStarted') });
          loadRef.current();
          stopWxTimer();
          wxTimer.current = setTimeout(wxTick, 1500);
        };
        const disconnectWx = async () => {
          const out = await post('/weixin/disconnect');
          if (!out.ok) { setNote({ ok: false, section: 'weixin', text: out.text }); return; }
          stopWxTimer();
          setNote({ ok: true, section: 'weixin', text: tt('weixinDisconnected') });
          loadRef.current();
        };

        // "Open in this app" availability, mirroring the shipped session-link rules:
        // a session the Host list dropped (or archived) is not navigable here.
        const linkState = (sessionId) => {
          try {
            const sessions = typeof ctx.sessions?.list?.getSnapshot === 'function' ? ctx.sessions.list.getSnapshot() : null;
            const workspaces = typeof ctx.workspaces?.list?.getSnapshot === 'function' ? ctx.workspaces.list.getSnapshot() : null;
            if (!sessions || !workspaces) return null;
            if (workspaces.state === 'error') return 'unavailable';
            if (sessions.phase === 'pending' || workspaces.phase === 'pending') return 'loading';
            if (Array.isArray(workspaces.archivedSessionIds) && workspaces.archivedSessionIds.includes(sessionId)) return 'archived';
            return Array.isArray(sessions.ids) && sessions.ids.includes(sessionId) ? 'available' : 'unavailable';
          } catch {
            return null;
          }
        };

        const openSession = (sessionId) => {
          try {
            ctx.uiWorkspace.openSession(sessionId);
          } catch {
            setNote({ ok: false, section: 'sessions', text: tt('actionFailed') });
          }
        };

        // Effective credential presence: the Host reports it across every
        // config layer (profile-patch values included), so the badge stays
        // truthful even when the value never passed through the form layer.
        const secretState = {};
        const nsView = mirror?.view?.namespaces?.find((v) => v && v.ns === NS);
        if (Array.isArray(nsView?.secrets)) {
          for (const s of nsView.secrets) {
            if (Array.isArray(s?.path)) secretState[s.path.join('.')] = s.set === true;
          }
        }
        const hostCreds = apiState.data?.bridge?.credentials;
        const configured = (pathKey, hostKey) => {
          if (hostCreds && typeof hostCreds[hostKey] === 'boolean') return hostCreds[hostKey];
          return secretState[pathKey] === true;
        };

        const commit = async (path, value) => {
          try {
            const ok = await form.mutate([value === undefined
              ? { op: 'unset', path }
              : { op: 'set', path, value }]);
            setNote(ok === true
              ? { ok: true, section: 'creds', text: tt('saved') }
              : { ok: false, section: 'creds', text: tt('saveFailed') });
          } catch {
            setNote({ ok: false, section: 'creds', text: tt('saveFailed') });
          }
        };

        const data = apiState.data;
        const bridge = data?.bridge ?? null;
        const sessions = Array.isArray(data?.sessions) ? data.sessions : [];

        wxPhaseRef.current = data?.weixin?.phase ?? 'idle';
        const wxServer = data?.weixin ?? null;
        const wxLinked = wxServer?.linked === true;
        const wxActive = wxServer?.active === true;
        const wxPhase = wxServer?.phase ?? 'idle';
        const wxInProgress = wxPhase === 'pending' || wxPhase === 'waiting' || wxPhase === 'scanning';
        const wxQr = wxInProgress ? (wxServer?.qrDataUrl || null) : null;
        const wxError = wxServer?.error || null;
        const wxIdentity = wxServer?.identity || null;

        let pill;
        if (bridge) {
          const creds = bridge.credentials ?? {};
          const missing = !creds.appIdSet || !creds.appSecretSet || !creds.appIdValid;
          pill = bridge.active
            ? { tone: 'ok', text: tt('statusActive') }
            : missing ? { tone: 'warn', text: tt('statusNeedsCreds') } : { tone: 'bad', text: tt('statusInactive') };
        } else {
          pill = { tone: 'idle', text: apiState.phase === 'loading' ? tt('loading') : tt('statusUnknown') };
        }

        const dotStyle = { ...styles.dot,
          ...(pill.tone === 'ok' ? styles.dotOk : pill.tone === 'warn' ? styles.dotWarn
            : pill.tone === 'bad' ? styles.dotBad : styles.dotIdle) };

        const statusPill = h('span', { style: styles.pill },
          h('span', { style: dotStyle }), pill.text);

        const credsReady = snap.status === 'ready' && snap.writable === true;

        // Section-scoped feedback: save notes render beside the credentials
        // they belong to, session-action notes beside the list.
        const noteLine = (section, style) => (note?.section === section
          ? h('p', { style }, note.text)
          : null);

        return h('div', { className: 'dsh-im-panel', style: styles.page },
          h('style', null, PANEL_CSS),
          h('div', { style: styles.column },

            h('div', { className: 'f-heading', style: styles.heading },
              h('h1', { style: styles.headingTitle }, tt('panelLabel')),
              h('div', { style: styles.headingMeta }, statusPill),
            ),
            h('p', { style: styles.intro }, tt('panelSummary')),

            h('section', { style: styles.section },
              h('div', { style: styles.sectionHead },
                h('h2', { style: styles.sectionTitle }, tt('sectionFeishu')),
                h('span', { style: styles.spacer }),
                noteLine('creds', { ...styles.note, ...(note?.ok === false ? styles.noteBad : {}) }),
              ),
              !credsReady
                ? h('p', { style: { ...styles.notice, color: 'var(--dsw-alias-label-secondary)' } },
                  snap.status === 'unavailable' ? tt('unavailable')
                    : snap.status !== 'ready' ? tt('loading') : tt('readOnly'))
                : h('div', { style: styles.surface },
                  h(CredField, {
                    kind: 'appId', label: tt('appId'),
                    isSet: configured('feishu.appId', 'appIdSet'),
                    display: hostCreds?.appId,
                    notConfiguredText: tt('notConfigured'), fallbackText: tt('configured'),
                    editLabel: tt('edit'), saveLabel: tt('saveAction'), cancelLabel: tt('cancel'),
                    secretPlaceholder: tt('secretPlaceholder'), onCommit: commit,
                  }),
                  h(CredField, {
                    kind: 'secret', label: tt('appSecret'),
                    isSet: configured('feishu.appSecret', 'appSecretSet'),
                    display: configured('feishu.appSecret', 'appSecretSet') ? SECRET_MASK : undefined,
                    notConfiguredText: tt('notConfigured'), fallbackText: tt('configured'),
                    editLabel: tt('edit'), saveLabel: tt('saveAction'), cancelLabel: tt('cancel'),
                    secretPlaceholder: tt('newSecretPlaceholder'), onCommit: commit,
                  }),
                ),
              h('p', { style: { ...styles.hint, marginTop: 8 } }, tt('credsHint')),
            ),

            h('section', { style: styles.section },
              h('div', { style: styles.sectionHead },
                h('h2', { style: styles.sectionTitle }, tt('sectionWeixin')),
                h('span', { style: styles.spacer }),
                noteLine('weixin', { ...styles.note, ...(note?.ok === false ? styles.noteBad : {}) }),
              ),
              h('p', { style: styles.hint }, tt('weixinIntro')),
              h('div', { style: styles.surface },
                h('div', { style: styles.credRow },
                  h('span', { style: styles.credLabel }, tt('weixinState')),
                  h('span', { style: wxActive ? styles.connectedRow : (wxLinked ? styles.valueText : styles.valueOff) },
                    wxActive ? ConnectedIcon({ size: 14 }) : null,
                    wxActive ? tt('weixinActive') : wxLinked ? tt('weixinLinked') : tt('weixinUnlinked')),
                  wxLinked
                    ? h(DangerButton, {
                        label: tt('weixinDisconnect'),
                        confirmLabel: tt('confirmWeixinDisconnect'),
                        onConfirm: disconnectWx,
                      })
                    : h('button', {
                        className: 'f-btn',
                        style: styles.button,
                        disabled: wxInProgress,
                        onClick: startWx,
                      }, wxInProgress ? tt('weixinLoggingIn') : tt('weixinScan')),
                ),
                wxLinked && wxIdentity
                  ? h('div', { style: styles.identity },
                      wxIdentity.userId ? h('p', { style: styles.hint }, `${tt('weixinUserId')}: ${wxIdentity.userId}`) : null,
                      wxIdentity.botId ? h('p', { style: styles.hint }, `${tt('weixinBotId')}: ${wxIdentity.botId}`) : null,
                      wxIdentity.linkedAt
                        ? h('p', { style: styles.hint }, `${tt('weixinLinkedAt')}: ${new Date(wxIdentity.linkedAt).toLocaleString()}`)
                        : null,
                    )
                  : null,
                wxInProgress && !wxQr
                  ? h('p', { style: styles.hint }, tt('loading'))
                  : null,
                wxQr
                  ? h('div', { style: styles.qrBox },
                      h('img', { src: wxQr, width: 220, height: 220, style: styles.qrImg, alt: 'WeChat QR' }),
                      h('p', { style: styles.hint }, tt('weixinQrHint')),
                    )
                  : null,
                wxError
                  ? h('p', { style: { ...styles.note, ...styles.noteBad } }, wxError)
                  : null,
              ),
            ),

            h('section', { style: styles.section },
              h('div', { style: styles.sectionHead },
                h('h2', { style: styles.sectionTitle }, tt('sectionSessions')),
                h('p', { style: styles.sectionMeta }, tt('mappingCount').replace('{n}', String(sessions.length))),
                h('span', { style: styles.spacer }),
                h('button', { className: 'f-btn', style: styles.button, onClick: () => loadRef.current() }, tt('refresh')),
                sessions.length > 0
                  ? h(DangerButton, { label: tt('resetAll'), confirmLabel: tt('confirmResetAll'), onConfirm: clearAll })
                  : null,
              ),
              h('p', { style: styles.hint }, tt('sessionsIntro')),
              data?.storePath
                ? h('p', { style: { ...styles.hint, ...styles.mono } }, `${tt('storePathLabel')}: ${data.storePath}`)
                : null,

              apiState.phase === 'error'
                ? h('p', { style: { ...styles.notice, ...styles.noticeError } }, apiState.error)
                : null,
              apiState.phase === 'loading' ? h('p', { style: styles.hint }, tt('loading')) : null,

              sessions.length > 0
                ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
                  sessions.map((row) => {
                    const state = linkState(row.sessionId);
                    return h('div', { className: 'f-row', style: styles.sessionRow, key: row.chatId },
                      h('span', { style: styles.rowGlyph }, FeishuPanelIcon({ size: 16 })),
                      h('div', { style: styles.rowContent },
                        h('span', { style: styles.rowTitle, title: row.chatId }, row.chatId),
                        h('span', { style: styles.rowSummary, title: row.sessionId },
                          h('span', { style: styles.mono }, shortSessionId(row.sessionId)),
                          h('span', null, '·'),
                          h('span', null, relativeTime(row.updatedAt, tt)),
                        ),
                      ),
                      h('div', { style: styles.rowActions },
                        h('button', {
                          className: 'f-btn', style: styles.button,
                          disabled: state === 'unavailable' || state === 'archived',
                          title: state === 'archived' ? tt('openArchived')
                            : state === 'unavailable' ? tt('openUnavailable') : undefined,
                          onClick: () => openSession(row.sessionId),
                        },
                          state === 'archived' ? tt('openArchived')
                            : state === 'unavailable' ? tt('openUnavailable') : tt('open')),
                        h(DangerButton, {
                          label: tt('reset'), confirmLabel: tt('confirmReset'),
                          onConfirm: () => clearOne(row.chatId),
                        }),
                      ),
                    );
                  }),
                )
                : apiState.phase === 'ready'
                  ? h('div', { style: styles.empty },
                    h('span', { style: styles.emptyGlyph }, FeishuPanelIcon({ size: 40 })),
                    h('p', { style: { margin: 0 } }, tt('emptySessions')),
                  )
                  : null,
              noteLine('sessions', { ...styles.note, marginTop: 10, ...(note?.ok === false ? styles.noteBad : {}) }),
            ),
          ),
        );
      };
    }

    /** Armed message ids, kept across re-renders within this page lifetime. */
    const armedBells = new Set();

    /**
     * Shared bell-outcome store: messageId → 'sent' | 'failed' | 'armed',
     * polled from the plugin API while any bell is mounted. All bells read
     * one store so a completed notice colors every row that shows it. The
     * same poll carries channel availability; with neither Weixin nor
     * Feishu configured, bells render nothing.
     */
    const bellOutcomes = new Map();
    let bellChannels = null; // { weixin, feishu } once the first poll answers
    const bellListeners = new Set();
    let bellPollTimer = null;

    function bellPollOnce() {
      return fetch(`${API_BASE}/notify/state`, { headers: { accept: 'application/json' } })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (!data) return;
          bellOutcomes.clear();
          for (const o of (data.outcomes ?? [])) {
            if (o && typeof o.messageId === 'string') bellOutcomes.set(o.messageId, o.state);
          }
          bellChannels = data.channels ?? null;
          for (const fn of bellListeners) fn();
        })
        .catch(() => { /* transient; the next tick retries */ });
    }

    function bellPollAttach() {
      bellListeners.add(bellPollOnce);
      bellPollOnce();
      if (bellPollTimer === null) bellPollTimer = setInterval(bellPollOnce, 3000);
    }

    function bellPollDetach() {
      bellListeners.delete(bellPollOnce);
      if (bellListeners.size === 0 && bellPollTimer !== null) {
        clearInterval(bellPollTimer);
        bellPollTimer = null;
      }
    }

    /** Small bell glyph; filled variant marks the armed state. */
    function BellGlyph(props) {
      const size = typeof props?.size === 'number' ? props.size : 16;
      const filled = props?.filled === true;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': 'true',
        fill: filled ? 'currentColor' : 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        style: { display: 'block' },
      },
        h('path', { d: 'M6 10a6 6 0 1 1 12 0c0 4 1.2 5.4 2 6.4.3.4 0 1.1-.6 1.1H4.6c-.6 0-.9-.7-.6-1.1.8-1 2-2.4 2-6.4Z' }),
        h('path', { d: 'M10.3 20.5a2 2 0 0 0 3.4 0' }),
      );
    }

    const bellStyles = {
      button: {
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: 26, height: 26, padding: 0, borderRadius: 8, border: '0.5px solid transparent',
        background: 'transparent', cursor: 'pointer', color: 'var(--dsw-alias-label-tertiary)',
      },
      buttonArmed: {
        color: 'var(--dsw-alias-state-warn-primary)',
        borderColor: 'var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-interactive-bg-hover)',
      },
      buttonSent: {
        color: 'var(--dsw-alias-state-success-primary)',
        borderColor: 'var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-interactive-bg-hover)',
      },
      buttonFailed: {
        color: 'var(--dsw-alias-state-error-primary)',
        borderColor: 'var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-interactive-bg-hover)',
      },
    };

    /**
     * One user message's notification bell. States: gray (off), amber
     * (armed — waiting for the turn to end), green (notice sent), red (send
     * failed). Arming posts to the plugin's own API; the Host pushes the
     * Feishu notice when the session's turn ends, so it works with the page
     * closed.
     */
    function makeNotifyBell(boundT) {
      return function NotifyBell(props) {
        const tt = typeof props?.t === 'function' ? props.t : boundT;
        const messageId = typeof props?.messageId === 'string' ? props.messageId : '';
        const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : '';
        const [armed, setArmed] = useState(() => armedBells.has(messageId));
        const [busy, setBusy] = useState(false);
        const [poll, setPoll] = useState(null); // { outcomes, channels } | null

        useEffect(() => {
          bellPollAttach();
          const sync = () => setPoll({ outcomes: new Map(bellOutcomes), channels: bellChannels });
          bellListeners.add(sync);
          return () => {
            bellListeners.delete(sync);
            bellPollDetach();
          };
        }, []);

        if (!messageId || !sessionId) return null;
        // Neither channel configured → the bell has nothing to deliver
        // through; hide it entirely once the first poll has answered.
        const channels = poll?.channels;
        if (channels && channels.weixin !== true && channels.feishu !== true) return null;

        const outcome = poll?.outcomes?.get(messageId);
        const tone = outcome === 'sent' ? 'sent'
          : outcome === 'failed' ? 'failed'
            : (armed || outcome === 'armed') ? 'armed' : 'off';

        const toggle = async () => {
          const next = !armed;
          setBusy(true);
          try {
            const res = await fetch(`${API_BASE}/notify/arm`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ sessionId, messageId, active: next }),
            });
            if (!res.ok) throw new Error(String(res.status));
            if (next) armedBells.add(messageId); else armedBells.delete(messageId);
            setArmed(next);
          } catch {
            setArmed(false);
            armedBells.delete(messageId);
          } finally {
            setBusy(false);
          }
        };

        const title = tone === 'sent' ? tt('notifySent')
          : tone === 'failed' ? tt('notifyFailedBell')
            : tone === 'armed' ? tt('notifyArmed') : tt('notifyArm');

        const style = tone === 'sent' ? { ...bellStyles.button, ...bellStyles.buttonSent }
          : tone === 'failed' ? { ...bellStyles.button, ...bellStyles.buttonFailed }
            : tone === 'armed' ? { ...bellStyles.button, ...bellStyles.buttonArmed }
              : bellStyles.button;

        return h('button', {
          className: 'f-bell',
          style,
          disabled: busy || tone === 'sent' || tone === 'failed',
          title,
          'aria-pressed': tone === 'armed' ? 'true' : 'false',
          onClick: toggle,
        }, h(BellGlyph, { filled: tone !== 'off' }));
      };
    }

    return {
      inject: ['slots', 'locale', 'configForms', 'layout', 'uiWorkspace', 'sessions', 'workspaces'],
      apply(ctx) {
        const t = ctx.locale.bind(LOCALE_NS);
        // The shared form over the plugin's entry; writes ride the settings
        // provider's remote namespace, so this module never needs one itself.
        const form = ctx.configForms.get(NS);
        const describeFace = ctx.configForms.describe();
        ctx.effect(() => ctx.locale.register(LOCALE_NS, DICTS), 'im-connect client: dictionaries');
        ctx.effect(
          () => ctx.configForms.whileServed([NS], () => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
            name: 'plugins.row.config',
            key: ROW_KEY,
            locale: LOCALE_NS,
          }, makeCard(form, describeFace, t)))),
          'im-connect client: row configuration page',
        );
        // The left-sidebar panel: status, credentials, and session mappings.
        ctx.effect(
          () => ctx.slots.inject('main', () => ctx.slots.register({
            name: 'main',
            key: PANEL_KEY,
            locale: LOCALE_NS,
          }, makePanel(ctx, form, describeFace, t))),
          'im-connect client: management panel',
        );
        ctx.effect(
          () => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_KEY,
            order: 20,
            locale: LOCALE_NS,
            label: () => t('panelLabel'),
          }, FeishuPanelIcon)),
          'im-connect client: sidebar entry',
        );
        // The bell on one durable user message: arm a Feishu completion notice
        // for that session's current turn. Arming rides the plugin's own API;
        // the Host half sends the notice when the agent next goes idle, so it
        // works with the page closed.
        ctx.effect(
          () => ctx.slots.inject('conversation.chat.user-actions', () => ctx.slots.register({
            name: 'conversation.chat.user-actions',
            id: 'im-connect-notify-bell',
            order: 10,
            locale: LOCALE_NS,
          }, makeNotifyBell(t))),
          'im-connect client: user-message notify bell',
        );
      },
    };
  },
});

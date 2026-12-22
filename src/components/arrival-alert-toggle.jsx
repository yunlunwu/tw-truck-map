import { useState } from 'react';
import { Icon, theme } from './shared.jsx';
import { useLang } from '../i18n.jsx';

export function ArrivalAlertToggle({ enabled, onChange, name, dark, label, fullWidth = false, disabled = false }) {
  const { t: tr } = useLang();
  const [message, setMessage] = useState('');
  const colors = theme(dark);

  const toggle = async (event) => {
    event.stopPropagation();
    if (enabled) {
      onChange(false);
      setMessage('');
      return;
    }
    if (!('Notification' in window)) {
      setMessage(tr('瀏覽器不支援通知'));
      return;
    }

    try {
      const permission = Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();
      if (permission !== 'granted') {
        setMessage(tr('通知權限未開啟，請允許通知後再試一次'));
        return;
      }
      onChange(true);
      setMessage('');
    } catch (error) {
      console.warn('notification permission request failed:', error);
      setMessage(tr('通知功能無法啟用'));
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: fullWidth ? 'stretch' : 'flex-start', gap: 4 }}>
      <button
        type="button"
        disabled={disabled}
        aria-label={tr(enabled ? '關閉 {name} 的到站提醒' : '啟用 {name} 的到站提醒', { name })}
        aria-pressed={enabled}
        onClick={toggle}
        style={{
          width: fullWidth ? '100%' : undefined,
          background: enabled ? colors.accentSoft : 'transparent',
          border: `1px solid ${enabled ? colors.accent : colors.border}`,
          borderRadius: 9,
          color: enabled ? colors.accentText : colors.textMuted,
          padding: fullWidth ? '10px 12px' : '6px 9px',
          cursor: disabled ? 'not-allowed' : 'pointer',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 5,
          fontSize: 11.5,
          fontWeight: 700,
          fontFamily: 'inherit',
          opacity: disabled ? 0.55 : 1,
        }}
      >
        {Icon.bell(enabled ? colors.accentText : colors.textMuted)}
        {enabled ? tr('關閉到站提醒') : label || tr('啟用到站提醒')}
      </button>
      {message && (
        <span role="alert" style={{ fontSize: 10.5, color: colors.warn, lineHeight: 1.4 }}>
          {message}
        </span>
      )}
    </div>
  );
}

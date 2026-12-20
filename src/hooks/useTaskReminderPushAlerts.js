import { useCallback, useEffect, useRef, useState } from 'react';
import {
  enablePushAlerts,
  isPushNotificationsSupported,
  sendTaskReminderTestAlert,
  syncExistingPushSubscription,
} from '../utils/pushNotifications';

const readInitialPermission = () => {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return window.Notification.permission || 'default';
};

export function useTaskReminderPushAlerts({ enabled = true, userId = '' } = {}) {
  const mountedRef = useRef(true);
  const [state, setState] = useState(() => ({
    supported: isPushNotificationsSupported(),
    enabled: false,
    permission: readInitialPermission(),
    checking: false,
    busy: false,
    message: '',
  }));

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshStatus = useCallback(async () => {
    const supported = isPushNotificationsSupported();
    const permission = readInitialPermission();
    if (!supported) {
      if (mountedRef.current) {
        setState({
          supported: false,
          enabled: false,
          permission: 'unsupported',
          checking: false,
          busy: false,
          message: 'Add PM Workspace to your iPhone Home Screen to receive push reminders.',
        });
      }
      return;
    }

    if (permission !== 'granted') {
      if (mountedRef.current) {
        setState((prev) => ({
          ...prev,
          supported: true,
          enabled: false,
          permission,
          checking: false,
          message: permission === 'denied'
            ? 'Notifications are blocked. Allow them in browser settings to get phone reminders.'
            : prev.message,
        }));
      }
      return;
    }

    setState((prev) => ({ ...prev, checking: true, supported: true, permission }));
    try {
      const result = await syncExistingPushSubscription();
      if (!mountedRef.current) return;
      setState({
        supported: Boolean(result?.supported),
        enabled: Boolean(result?.enabled),
        permission: result?.permission || permission,
        checking: false,
        busy: false,
        message: result?.enabled ? '' : (result?.message || ''),
      });
    } catch {
      if (!mountedRef.current) return;
      setState((prev) => ({ ...prev, checking: false }));
    }
  }, []);

  useEffect(() => {
    if (!enabled || !userId) return;
    void refreshStatus();
  }, [enabled, refreshStatus, userId]);

  const enableAlerts = useCallback(async () => {
    setState((prev) => ({ ...prev, busy: true, message: '' }));
    try {
      const result = await enablePushAlerts();
      if (!mountedRef.current) return result;
      setState({
        supported: Boolean(result?.supported),
        enabled: Boolean(result?.enabled),
        permission: result?.permission || readInitialPermission(),
        checking: false,
        busy: false,
        message: result?.message || '',
      });
      return result;
    } catch (error) {
      const fallback = {
        supported: isPushNotificationsSupported(),
        enabled: false,
        permission: readInitialPermission(),
        message: error?.message || 'Unable to enable phone alerts right now.',
      };
      if (mountedRef.current) {
        setState({ ...fallback, checking: false, busy: false });
      }
      return fallback;
    }
  }, []);

  const sendTestAlert = useCallback(async () => {
    setState((prev) => ({ ...prev, busy: true, message: '' }));
    try {
      const result = await sendTaskReminderTestAlert();
      if (!mountedRef.current) return result;
      setState({
        supported: Boolean(result?.supported),
        enabled: Boolean(result?.enabled),
        permission: result?.permission || readInitialPermission(),
        checking: false,
        busy: false,
        message: result?.message || '',
      });
      return result;
    } catch (error) {
      const fallback = {
        supported: isPushNotificationsSupported(),
        enabled: true,
        permission: readInitialPermission(),
        message: error?.message || 'Unable to send a test reminder right now.',
      };
      if (mountedRef.current) {
        setState({ ...fallback, checking: false, busy: false });
      }
      return fallback;
    }
  }, []);

  return {
    ...state,
    refreshStatus,
    enableAlerts,
    sendTestAlert,
  };
}

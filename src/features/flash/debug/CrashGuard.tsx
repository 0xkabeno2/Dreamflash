/**
 * Outermost crash guard. Uses only plain react-native views so it still renders when theme,
 * navigation or any provider is what broke. It never closes on its own: the user copies the
 * logs first, then chooses to restart.
 *
 * Also shows the report from the previous launch when the app died before it could render
 * (fatal JS error during startup).
 */
import Clipboard from '@react-native-clipboard/clipboard';
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { flashLog, type FlashCrash } from './flashLog';

type State = { crash: FlashCrash | null; fromLastLaunch: boolean; copied: boolean; attempt: number };

export class CrashGuard extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    const last = flashLog.getLastCrash();
    this.state = { crash: last, fromLastLaunch: !!last, copied: false, attempt: 0 };
    if (last) console.error('DREAMFLASH_CRASH_SCREEN last-launch');
  }

  componentDidMount() {
    flashLog.setFatalHandler(crash => {
      console.error('DREAMFLASH_CRASH_SCREEN fatal-js');
      this.setState({ crash, fromLastLaunch: false, copied: false });
    });
  }

  componentWillUnmount() {
    flashLog.setFatalHandler(null);
  }

  static getDerivedStateFromError(error: unknown): Partial<State> {
    const e = error instanceof Error ? error : new Error(String(error));
    return { crash: { at: Date.now(), message: `${e.name}: ${e.message}`, stack: e.stack || '', source: 'render' }, fromLastLaunch: false, copied: false };
  }

  componentDidCatch(error: unknown, info: { componentStack?: string | null }) {
    const crash = flashLog.recordCrash(error, 'render', info?.componentStack || undefined);
    console.error('DREAMFLASH_CRASH_SCREEN render');
    this.setState({ crash, fromLastLaunch: false });
  }

  copy = () => {
    Clipboard.setString(flashLog.getReport());
    this.setState({ copied: true });
  };

  restart = () => {
    flashLog.clearLastCrash();
    flashLog.info('[CrashGuard] user restarted from crash screen');
    this.setState(s => ({ crash: null, fromLastLaunch: false, copied: false, attempt: s.attempt + 1 }));
  };

  render() {
    const { crash, fromLastLaunch, copied, attempt } = this.state;
    if (!crash) return <React.Fragment key={attempt}>{this.props.children}</React.Fragment>;

    return (
      <View style={styles.root} testID="dreamflash-crash-screen">
        <Text style={styles.title}>Oops! 😅</Text>
        <Text style={styles.sub}>
          {fromLastLaunch ? 'Dreamflash crashed last time it opened.' : 'Dreamflash hit an error.'} Your wallets are safe. Copy the logs
          and send them so the fix can ship.
        </Text>
        <ScrollView style={styles.box} contentContainerStyle={styles.boxInner}>
          <Text selectable style={styles.err}>
            {crash.message}
          </Text>
          <Text selectable style={styles.mono}>
            {crash.stack}
          </Text>
          {crash.componentStack ? (
            <Text selectable style={styles.mono}>
              {`Component stack:${crash.componentStack}`}
            </Text>
          ) : null}
        </ScrollView>
        <Pressable testID="dreamflash-copy-logs" onPress={this.copy} style={[styles.btn, styles.btnPrimary]}>
          <Text style={styles.btnPrimaryText}>{copied ? 'Copied ✓' : 'Copy logs'}</Text>
        </Pressable>
        <Pressable testID="dreamflash-restart" onPress={this.restart} style={styles.btn}>
          <Text style={styles.btnText}>{fromLastLaunch ? 'Open Dreamflash' : 'Restart Dreamflash'}</Text>
        </Pressable>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#1B1C1E', paddingHorizontal: 20, paddingTop: 64, paddingBottom: 32 },
  title: { color: '#FFFFFF', fontSize: 26, fontWeight: '800', textAlign: 'center' },
  sub: { color: 'rgba(224,232,255,0.7)', fontSize: 15, fontWeight: '600', textAlign: 'center', marginTop: 12, lineHeight: 21 },
  box: { flex: 1, marginTop: 20, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.06)' },
  boxInner: { padding: 14 },
  err: { color: '#FF6B6B', fontSize: 14, fontWeight: '700', marginBottom: 10 },
  mono: { color: 'rgba(224,232,255,0.75)', fontSize: 11, fontFamily: 'monospace', marginBottom: 10 },
  btn: { marginTop: 12, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(14,118,253,0.08)' },
  btnPrimary: { backgroundColor: '#0E76FD' },
  btnText: { color: '#0E76FD', fontSize: 17, fontWeight: '800' },
  btnPrimaryText: { color: '#FFFFFF', fontSize: 17, fontWeight: '800' },
});

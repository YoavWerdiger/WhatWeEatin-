import React, { useRef, useEffect } from 'react';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  Animated,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { colors } from '../src/theme/colors';
import { typography, fontFamilies } from '../src/theme/typography';
import { spacing } from '../src/theme/spacing';
import { GlassButton } from '../src/components/native/GlassButton';
import { useUserStore } from '../src/store/userStore';
import { useAuthStore } from '../src/store/authStore';
import { useTranslation } from '../src/i18n/t';
import { AdBanner } from '../src/components/ads/AdBanner';
import { HomeMosaic } from '../src/components/HomeMosaic';

import { isFirebaseConfigured } from '../src/services/firebase';
import { useReducedMotion } from 'react-native-reanimated';

export default function HomeScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const user = useUserStore((s) => s.user);
  const demo = !isFirebaseConfigured();
  const reduceMotion = useReducedMotion();
  const authUser = useAuthStore((s) => s.user);
  const displayName = authUser?.displayName || user.name;

  const fadeAnim = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;
  const slideAnim = useRef(new Animated.Value(reduceMotion ? 0 : 24)).current;

  useEffect(() => {
    if (reduceMotion) return;
    const entrance = Animated.parallel([
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 280,
        useNativeDriver: true,
      }),
      Animated.spring(slideAnim, {
        toValue: 0,
        tension: 40,
        friction: 7,
        useNativeDriver: true,
      }),
    ]);
    entrance.start();
    return () => entrance.stop();
  }, [reduceMotion, fadeAnim, slideAnim]);

  return (
    <SafeAreaView style={styles.container}>
      {/* Backdrop: a tilted grid of food photos drifting under an orange wash */}
      <HomeMosaic />

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <Animated.View
          style={[
            styles.content,
            {
              opacity: fadeAnim,
              transform: [{ translateY: slideAnim }],
            },
          ]}
        >
          {/* Two-tone title: the question's second line in brand orange */}
          <Text style={styles.title} accessibilityRole="header">
            {t('home.title').split('\n').map((line, i, all) => (
              <Text key={i} style={i === all.length - 1 && all.length > 1 ? styles.titleAccent : undefined}>
                {line}
                {i < all.length - 1 ? '\n' : ''}
              </Text>
            ))}
          </Text>
          <Text style={styles.subtitle}>{demo ? t('demo.hint') : t('home.subtitle')}</Text>

          <View style={styles.actions}>
            <GlassButton
              title={demo ? t('demo.title') : t('home.createSession')}
              onPress={() => router.push('/session/create')}
            />
            {!demo && <GlassButton
              title={t('home.joinSession')}
              prominent={false}
              onPress={() => router.push('/session/join')}
            />}
          </View>
        </Animated.View>

        {!demo && <View style={styles.footer}>
          {/* Low-risk placement: between sessions on home — never on swipe stack */}
          <AdBanner placement="home_footer" />
          <GlassButton
            title={
              authUser?.provider === 'anonymous'
                ? t('home.guestHint')
                : displayName || authUser?.email || t('home.signedIn')
            }
            prominent={false}
            fullWidth={false}
            onPress={() => router.push(authUser?.provider === 'anonymous' ? '/auth' : '/account')}
          />
        </View>}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  scroll: { flexGrow: 1, paddingTop: spacing.lg, paddingHorizontal: spacing.lg },
  content: {
    flexGrow: 1,
    justifyContent: 'flex-end',
    gap: spacing.lg,
    paddingBottom: spacing.xl,
  },
  // SF Pro Rounded, black and tight — friendly and loud, like a menu headline
  title: {
    fontFamily: fontFamilies.rounded,
    fontSize: 54,
    lineHeight: 56,
    fontWeight: '900',
    letterSpacing: -1.5,
    color: colors.text,
  },
  titleAccent: {
    color: colors.primaryDark,
  },
  subtitle: {
    ...typography.body,
    fontSize: 16,
    lineHeight: 23,
    color: colors.textSecondary,
    maxWidth: 300,
  },
  actions: {
    gap: spacing.md,
    marginTop: spacing.lg,
  },
  footer: {
    alignItems: 'center',
    paddingBottom: spacing.lg,
    gap: spacing.sm,
    width: '100%',
  },
});

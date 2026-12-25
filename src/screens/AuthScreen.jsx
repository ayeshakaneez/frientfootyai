import { useState } from 'react';
import {
  KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet,
  TextInput, useWindowDimensions, View,
} from 'react-native';
import { useNavigate } from '../navigation';
import { signIn, signUp } from '../services/api';
import { storage } from '../storage';
import { AppColors, FontFamily } from '../theme';
import { Label } from '../ui';
import { FootyLogo } from './SplashScreen';

export default function AuthScreen({ isSignUp = false }) {
  // 1. Logic. Both pages use the same form and API functions.
  const navigate = useNavigate();
  const { width, height } = useWindowDimensions();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [confirmError, setConfirmError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const compact = height < 630;
  const logoSize = Math.min(100, Math.max(72, height * 0.13));
  const fieldStyle = [styles.input, (width <= 600 || height <= 520) && styles.mobileInput];

  function changeConfirmation(value) {
    setConfirmPassword(value);
    setConfirmError(false);
    setError('');
  }

  async function handleSubmit() {
    if (loading) return;
    if (!email.trim() || !password || (isSignUp && !name.trim())) {
      setError('Please fill in all the fields.');
      return;
    }
    if (isSignUp && password !== confirmPassword) {
      setConfirmError(true);
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    setError('');
    setConfirmError(false);
    try {
      if (isSignUp) {
        const result = await signUp({ fullName: name.trim(), email: email.trim(), password });
        if (result.success) navigate('/signin', { replace: true });
        else setError(result.message || 'Sign up failed');
      } else {
        const result = await signIn({ Email: email.trim(), Password: password });
        if (result.success) {
          // Keep the account and favourite token. Never save the password.
          const user = { ...result.user, favoriteToken: result.favoriteToken };
          storage.setItem('user', JSON.stringify(user));
          navigate('/home', { replace: true });
        } else {
          setError(result.message || 'Invalid email or password');
        }
      }
    } catch (err) {
      if (!err.status) setError('Network error. Please try again.');
      else if (!isSignUp && err.status === 422) setError('Invalid email or password');
      else setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  let subtitle = 'Smart Football Analytics';
  let submitLabel = 'Sign In';
  let question = "Don't have an account?";
  let switchLabel = 'Sign Up';
  let switchPage = '/signup';
  if (isSignUp) {
    subtitle = 'Create Your Account';
    submitLabel = 'Sign Up';
    question = 'Already have an account?';
    switchLabel = 'Sign In';
    switchPage = '/signin';
  }

  // 2. Screen. Scroll when the keyboard covers the bottom of the form.
  return (
    <KeyboardAvoidingView style={styles.page} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.container, compact && styles.shortScreen]}>
        <View style={styles.content}>
          <FootyLogo size={logoSize} />
          <View style={[styles.titleRow, compact && styles.tightTitle]}>
            <Label style={styles.title}>Footy</Label>
            <Label style={[styles.title, styles.ai]}>AI</Label>
          </View>
          <Label style={[styles.subtitle, compact && styles.tightSubtitle]}>{subtitle}</Label>

          <View style={[styles.form, compact && styles.tightForm]}>
            {!!error && <Label accessibilityRole="alert" style={styles.error}>{error}</Label>}
            {isSignUp && (
              <TextInput value={name} onChangeText={setName} placeholder="Full Name" accessibilityLabel="Full Name"
                autoCapitalize="words" autoComplete="name" style={fieldStyle} placeholderTextColor="#757575" />
            )}
            <TextInput value={email} onChangeText={setEmail} placeholder="Email" accessibilityLabel="Email"
              keyboardType="email-address" autoCapitalize="none" autoCorrect={false}
              autoComplete="email" style={fieldStyle} placeholderTextColor="#757575" />
            <TextInput value={password} onChangeText={setPassword} placeholder="Password" accessibilityLabel="Password"
              secureTextEntry autoCapitalize="none" autoCorrect={false} placeholderTextColor="#757575"
              autoComplete={isSignUp ? 'new-password' : 'current-password'} style={fieldStyle}
              onSubmitEditing={isSignUp ? undefined : handleSubmit} />
            {isSignUp && (
              <View>
                <TextInput value={confirmPassword} onChangeText={changeConfirmation} placeholder="Confirm Password"
                  secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="new-password"
                  accessibilityLabel="Confirm Password" placeholderTextColor="#757575"
                  onSubmitEditing={handleSubmit} style={[fieldStyle, confirmError && styles.invalid]} />
                {confirmError && <Label style={styles.errorHint}>Passwords do not match</Label>}
              </View>
            )}
            <Pressable disabled={loading} onPress={handleSubmit} accessibilityRole="button"
              accessibilityState={{ busy: loading }} style={[styles.submit, loading && styles.loading]}>
              <Label style={styles.submitText}>{submitLabel}</Label>
            </Pressable>
          </View>

          <View style={[styles.switchRow, compact && styles.tightSwitch]}>
            <Label style={styles.question}>{question}</Label>
            <Pressable accessibilityRole="button" disabled={loading} style={styles.switch}
              onPress={() => navigate(switchPage, { replace: true })}>
              <Label style={styles.switchText}>{switchLabel}</Label>
            </Pressable>
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

// 3. Styles
const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: AppColors.backgroundLight },
  container: { flexGrow: 1, padding: 20, alignItems: 'center', justifyContent: 'center' },
  shortScreen: { paddingVertical: 12 },
  content: { width: '100%', maxWidth: 320, alignItems: 'center' },
  titleRow: { flexDirection: 'row', alignItems: 'center', marginTop: 20, marginBottom: 8 },
  tightTitle: { marginTop: 12 },
  title: { fontSize: 36, fontWeight: '700', letterSpacing: -0.5, color: AppColors.textPrimary },
  ai: { fontWeight: '800', color: AppColors.primary },
  subtitle: { fontSize: 14, fontWeight: '300', letterSpacing: 1, textAlign: 'center', color: AppColors.textSecondary, marginBottom: 32 },
  tightSubtitle: { marginBottom: 16 },
  form: { width: '100%', gap: 16 },
  tightForm: { gap: 10 },
  input: { width: '100%', paddingVertical: 14, paddingHorizontal: 16, borderRadius: 10, backgroundColor: '#fff', color: AppColors.textPrimary, borderWidth: 1, borderColor: '#13ec3733', fontFamily: FontFamily, fontSize: 14 },
  mobileInput: { fontSize: 16 },
  invalid: { borderColor: '#c62828', borderWidth: 1.5 },
  error: { padding: 10, fontSize: 14, textAlign: 'center', borderRadius: 8, backgroundColor: '#ffebee', color: '#c62828' },
  errorHint: { fontSize: 12, marginLeft: 4, marginTop: 4, color: '#c62828' },
  submit: { width: '100%', minHeight: 44, marginTop: 8, paddingHorizontal: 16, paddingVertical: 14, borderRadius: 10, alignItems: 'center', backgroundColor: AppColors.primary },
  submitText: { fontSize: 16, fontWeight: '700', color: AppColors.backgroundDark },
  loading: { opacity: 0.7 },
  switchRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'center', marginTop: 24 },
  tightSwitch: { marginTop: 12 },
  question: { fontSize: 14, color: AppColors.textSecondary },
  switch: { minHeight: 44, justifyContent: 'center' },
  switchText: { color: AppColors.primary, fontWeight: '700', fontSize: 14 },
});

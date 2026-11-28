import { useLocalSearchParams } from 'expo-router';
import { CredentialForm } from '@/components/credential-form';

export default function NewCredentialScreen() {
  const { platform } = useLocalSearchParams<{ platform?: string }>();
  return <CredentialForm initialPlatform={typeof platform === 'string' ? platform.trim().slice(0, 120) : ''} />;
}

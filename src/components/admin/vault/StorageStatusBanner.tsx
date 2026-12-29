import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { storageStatusQueryOptions } from './queries';
import styles from './StorageStatusBanner.module.css';

/** Shown across the admin area until the Vault holds every Storage entry and private files have a bucket of their own. */
export function StorageStatusBanner() {
  const { data } = useQuery(storageStatusQueryOptions);
  if (!data || (data.storageConfigured && data.privateBucketConfigured)) return null;
  if (data.storageConfigured) {
    return (
      <Alert className={styles.banner}>
        <AlertTitle>Private files share the public bucket</AlertTitle>
        <AlertDescription>
          Only the storage provider’s per-object permissions keep them private, and some providers ignore those. Set a private bucket in the{' '}
          <Link to="/admin/settings/vault">Vault</Link>, then run <code>move-files-to-private-bucket</code> under{' '}
          <Link to="/admin/tasks">Tasks</Link>.
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert
      variant="destructive"
      className={styles.banner}
    >
      <AlertTitle>Storage is not configured</AlertTitle>
      <AlertDescription>
        Uploads and downloads fail until the S3 connection and CDN URL are set in the <Link to="/admin/settings/vault">Vault</Link>.
      </AlertDescription>
    </Alert>
  );
}

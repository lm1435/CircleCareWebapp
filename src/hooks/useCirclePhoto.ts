import { useMutation, useQueryClient, type UseMutationResult } from '@tanstack/react-query';
import { uploadCirclePhoto, deleteCirclePhoto } from '@/api/circlePhoto';
import type { Circle } from '@/api/circles';
import type { CircleDetail } from '@/api/circleMembers';
import { queryKeys } from '@/lib/queryKeys';
import { useCircleAdminOnError } from '@/hooks/useCircleAdmin';

/** `file` = add or change the photo; `null` = remove it. */
interface CirclePhotoChange {
  file: File | null;
}

/**
 * The care recipient's shared photo (owner or manager): upload through the photo upload-url route, remove through
 * DELETE /photo. A removal writes `recipient_photo_url: null` into both circle caches at once, so the shared color
 * shows on every avatar without waiting for the refetch; an upload is confirmed by the refetch (the new photo is a
 * signed url the server mints). Failures use the same toasts as every other circle admin write (frozen -> upgrade
 * prompt, view-only / 403 -> permission message, archived, generic save failure).
 */
export function useCirclePhoto(circleId: string): UseMutationResult<void, unknown, CirclePhotoChange> {
  const queryClient = useQueryClient();
  const onError = useCircleAdminOnError(circleId, 'update');
  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.circle(circleId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.circleDetail(circleId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.circles });
  };
  return useMutation({
    mutationFn: async ({ file }: CirclePhotoChange) => {
      if (file) await uploadCirclePhoto(circleId, file);
      else await deleteCirclePhoto(circleId);
    },
    onSuccess: (_result, { file }) => {
      if (!file) {
        queryClient.setQueryData<CircleDetail | undefined>(queryKeys.circleDetail(circleId), (old) =>
          old ? { ...old, recipient_photo_url: null } : old
        );
        queryClient.setQueryData<Circle[] | undefined>(queryKeys.circles, (old) =>
          old?.map((c) => (c.id === circleId ? { ...c, recipient_photo_url: null } : c))
        );
      }
      refresh();
    },
    onError: (error: unknown) => {
      onError(error);
      // The row may already point at the new photo (the route saves it before the bytes land): re-read.
      refresh();
    },
  });
}

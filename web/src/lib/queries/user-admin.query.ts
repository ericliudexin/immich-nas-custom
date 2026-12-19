import { getHeatmapRange } from '#lib';
import { asMutation, queryClient } from '#lib/queries/client.ts';
import { QueryKeys } from '#lib/queries/query-keys.ts';
import { findOrFail, replaceById } from '#lib/utils/array-utils.ts';
import {
  CalendarHeatmapType,
  createUserAdmin,
  deleteUserAdmin,
  getUserCalendarHeatmapAdmin,
  getUserPreferencesAdmin,
  getUserSessionsAdmin,
  getUserStatisticsAdmin,
  restoreUserAdmin,
  searchUsersAdmin,
  updateUserAdmin,
  type UserAdminResponseDto,
} from '@immich/sdk';
import { queryOptions } from '@tanstack/svelte-query';

// Settings provided by this server fork. Keep them local to Web admin queries.
type UserAdminSettings = {
  uploadRoot?: string | null;
  mlExcludedFolders?: string[];
  excludeFromMl?: boolean;
};

type UserAdminUpdateRequest = Parameters<typeof updateUserAdmin>[0] & { userAdminUpdateDto: UserAdminSettings };

export const searchUsersAdminQuery = ({ withDeleted = false }: { withDeleted?: boolean } = {}) =>
  queryOptions({
    queryKey: QueryKeys.adminUsers({ withDeleted: true }),
    queryFn: ({ signal }) => searchUsersAdmin({ withDeleted: true }, { signal }),
    select: (users) => (withDeleted ? users : users.filter((user) => !user.deletedAt)),
  });

export const getUserAdminQuery = (id: string) =>
  queryOptions({
    ...searchUsersAdminQuery({ withDeleted: true }),
    select: (users): UserAdminResponseDto & UserAdminSettings => {
      const user = findOrFail(id)(users);
      return {
        ...user,
        uploadRoot: 'uploadRoot' in user && typeof user.uploadRoot === 'string' ? user.uploadRoot : null,
        mlExcludedFolders:
          'mlExcludedFolders' in user && Array.isArray(user.mlExcludedFolders) ? user.mlExcludedFolders : [],
        excludeFromMl: 'excludeFromMl' in user && user.excludeFromMl === true,
      };
    },
  });

export const getUserPreferencesAdminQuery = (id: string) =>
  queryOptions({
    queryKey: QueryKeys.adminUserPreferences({ id }),
    queryFn: ({ signal }) => getUserPreferencesAdmin({ id }, { signal }),
  });

export const getUserStatisticsAdminQuery = (id: string) =>
  queryOptions({
    queryKey: QueryKeys.adminUserStatistics({ id }),
    queryFn: ({ signal }) => getUserStatisticsAdmin({ id }, { signal }),
    staleTime: 0,
  });

export const getUserSessionsAdminQuery = (id: string) =>
  queryOptions({
    queryKey: QueryKeys.adminUserSessions({ id }),
    queryFn: ({ signal }) => getUserSessionsAdmin({ id }, { signal }),
  });

export const getUserCalendarHeatmapAdminQuery = (id: string) =>
  queryOptions({
    queryKey: QueryKeys.adminUserCalendarHeatmap({ id, type: CalendarHeatmapType.Upload }),
    queryFn: ({ signal }) =>
      getUserCalendarHeatmapAdmin({ ...getHeatmapRange(), id, $type: CalendarHeatmapType.Upload }, { signal }),
    staleTime: 0,
  });

export const createUserAdminMutation = () =>
  asMutation(createUserAdmin, {
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: QueryKeys.adminUsers({ withDeleted: true }), exact: true }),
    meta: { error: { toast: 'errors.unable_to_create_user' } },
  });

export const updateUserAdminMutation = () =>
  asMutation<[UserAdminUpdateRequest, options?: Parameters<typeof updateUserAdmin>[1]], UserAdminResponseDto>(
    updateUserAdmin,
    { onSuccess: onUpdateSuccess, meta: { success: { toast: true } } },
  );

export const deleteUserAdminMutation = () =>
  asMutation(deleteUserAdmin, {
    onSuccess: onUpdateSuccess,
    meta: { success: { toast: true }, error: { toast: 'errors.unable_to_delete_user' } },
  });

export const restoreUserAdminMutation = () =>
  asMutation(restoreUserAdmin, {
    onSuccess: onUpdateSuccess,
    meta: { success: { toast: true }, error: { toast: 'errors.unable_to_restore_user' } },
  });

const onUpdateSuccess = (user: UserAdminResponseDto) =>
  queryClient.setQueryData(searchUsersAdminQuery().queryKey, replaceById(user));

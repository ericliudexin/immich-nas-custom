<script lang="ts">
  import { Field, HelperText, Input, Switch, Textarea } from '@immich/ui';
  import { t } from 'svelte-i18n';

  let {
    uploadRoot = $bindable(),
    excludeFromMl = $bindable(),
    folders = $bindable(),
    uploadRootError,
  }: {
    uploadRoot: string;
    excludeFromMl: boolean;
    folders: string;
    uploadRootError: string;
  } = $props();
</script>

<Field
  label={$t('admin.user_upload_root')}
  description={$t('admin.user_upload_root_description')}
  invalid={!!uploadRootError}
  class="mt-4"
>
  <Input bind:value={uploadRoot} />
  {#if uploadRootError}
    <HelperText color="danger">{uploadRootError}</HelperText>
  {/if}
</Field>

<Field label={$t('admin.user_exclude_from_ml')} description={$t('admin.user_exclude_from_ml_description')} class="mt-4">
  <Switch bind:checked={excludeFromMl} />
</Field>

<Field label={$t('admin.user_ml_folders')} description={$t('admin.user_ml_folders_hint')} class="mt-4">
  <Textarea bind:value={folders} rows={3} placeholder="/eric/photo/私人" />
</Field>

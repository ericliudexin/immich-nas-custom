import path from 'node:path';

export function studentRoot() {
  const root = process.env.IMMICH_STUDENT_PHOTO_ROOT;
  return root && path.isAbsolute(root) && path.basename(root) === 'student_photos' ? path.resolve(root) : undefined;
}

export function isStudentPhoto(file: string, uploadRoot?: string | null) {
  const root = studentRoot();
  return (
    !!root &&
    !!uploadRoot &&
    path.resolve(uploadRoot) === path.join(path.dirname(root), 'photos') &&
    path.isAbsolute(file) &&
    path.resolve(file).startsWith(root + path.sep)
  );
}

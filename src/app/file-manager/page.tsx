"use client";

import { RequireRole } from "@/components/auth/RequireRole";
import { FileManager } from "@/components/filemanager/FileManager";

export default function FileManagerPage() {
  return (
    <RequireRole roles={["admin"]}>
      <FileManager folderId="root" />
    </RequireRole>
  );
}

"use client";

import { useParams } from "next/navigation";
import { RequireRole } from "@/components/auth/RequireRole";
import { FileManager } from "@/components/filemanager/FileManager";

export default function FileManagerFolderPage() {
  const { folderId } = useParams<{ folderId: string }>();
  return (
    <RequireRole roles={["admin"]}>
      <FileManager key={folderId} folderId={folderId} />
    </RequireRole>
  );
}

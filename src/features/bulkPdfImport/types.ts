import type { components } from "@/api/generated/schema";
import type { PdfOutlineEntry } from "@/features/pdfs/searchAndOutline";

export type Book = components["schemas"]["Book"];
export type BookDraft = components["schemas"]["BookDraft"];
export type Candidate = components["schemas"]["Candidate"];
export type Decision = components["schemas"]["Decision"];
export type Edition = components["schemas"]["Edition"];
export type EditionDraft = components["schemas"]["EditionDraft"];
export type Hit = components["schemas"]["Hit"];
export type Prefill = components["schemas"]["Prefill"];

export type IsbnSource = "metadata" | "front_matter" | "back_cover" | "filename";
export type TitleSource = "pdf_metadata" | "first_page" | "filename" | "provider" | "manual";
export type AuthorSource = "pdf_metadata" | "first_page" | "provider" | "manual";
export type CoverChoice = "pdf" | "provider" | "text";
export type ChapterSource = "pdf_outline" | "provider" | "none";

export interface IsbnCandidate {
  isbn13: string;
  source: IsbnSource;
  labeled: boolean;
  rawFormat: "isbn13" | "isbn10";
}

export interface ExtractedCoverBlob {
  blob: Blob;
  mime: "image/webp" | "image/jpeg";
  width: number;
  height: number;
  bytes: number;
  previewUrl: string | null;
}

export interface BulkChapterDraft {
  id: string;
  title: string;
  startPage: number | null;
  endPage: number | null;
  depth: number;
  selected: boolean;
}

export interface ProviderCoverRef {
  provider: "ol" | "google";
  cover_ref: string;
}

export interface BulkDuplicateMatch {
  origin: "batch" | "shelf";
  matchedBy: "sha256" | "ol_work_id" | "isbn13" | "ol_edition_id" | "title_author";
  existingBookId?: string;
  existingTitle?: string;
  existingAuthor?: string;
  existingItemId?: string;
  existingFilename?: string;
  message: string;
}

export type BulkConflict =
  | {
      kind: "duplicate_book";
      matchedBy: "ol_work_id" | "isbn13" | "ol_edition_id";
      candidates: Candidate[];
      actions: ("track_existing" | "add_edition")[];
    }
  | {
      kind: "possible_duplicate";
      candidates: Candidate[];
      actions: ("track_existing" | "confirm_distinct")[];
      digest: string;
    }
  | {
      kind: "deleted_match";
      matchedBy: "ol_work_id" | "isbn13" | "ol_edition_id" | "title_author";
      candidates: Candidate[];
      actions: ("restore" | "create_new_after_delete")[];
      digest: string;
    }
  | {
      kind: "identity_conflict";
      message: string;
      candidates: Candidate[];
    };

export type BulkFailureStage = "inspect" | "cover" | "book" | "edition" | "attach_check" | "pdf";

export type BulkItemStatus =
  | "inspecting"
  | "ready"
  | "invalid"
  | "queued"
  | "uploading_cover"
  | "creating_book"
  | "adding_edition"
  | "checking_existing"
  | "uploading_pdf"
  | "waiting_rate_limit"
  | "imported"
  | "skipped"
  | "conflict"
  | "error";

export type BulkImportAction =
  | { mode: "create_book"; decision?: Decision }
  | { mode: "add_edition"; targetBookId: string }
  | { mode: "attach_existing"; targetBookId: string; targetEditionId: string; bookTitle?: string; editionLabel?: string };

export interface BulkProviderLookupState {
  status: "idle" | "searching" | "loading_prefill" | "error";
  query: string;
  mode: "isbn" | "title";
  hits: Hit[];
  searched: boolean;
  error: string | null;
  appliedProvider: { provider: Hit["provider"]; providerId: string; title: string } | null;
  loadingHitKey: string | null;
  providerChapters: BulkChapterDraft[];
  providerTocSource: EditionDraft["toc_source"] | null;
}

export interface BulkPdfItem {
  id: string;
  file: File;
  filename: string;
  byteSize: number;
  sha256: string | null;
  pageCount: number | null;
  isLandscape: boolean;
  warnings: string[];

  // Editable draft metadata
  title: string;
  titleSource: TitleSource;
  author: string;
  authorSource: AuthorSource;
  description: string;
  isbn13: string;
  isbnSource: IsbnSource | null;
  isbnCandidates: IsbnCandidate[];
  olWorkId: string;
  olEditionId: string;
  editionLabel: string;

  // Extracted cover + provider cover choice (never uploads extracted cover to providers)
  pdfCover: ExtractedCoverBlob | null;
  providerCover: ProviderCoverRef | null;
  coverChoice: CoverChoice;

  // Extracted PDF outline + optional provider chapters
  rawOutline: PdfOutlineEntry[];
  includeChapters: boolean;
  includeSubheadings: boolean;
  chapterSource: ChapterSource;
  chapters: BulkChapterDraft[];

  // Lookup UI state (user-triggered only)
  lookup: BulkProviderLookupState;

  // Review selection & duplicate tracking
  selected: boolean;
  expanded: boolean;
  duplicate: BulkDuplicateMatch | null;

  // Commit / resumable retry state
  status: BulkItemStatus;
  failureStage: BulkFailureStage | null;
  error: string | null;
  pdfUploadSubstage: string | null;
  retryWaitSeconds: number | null;
  stagedCoverId: string | null;
  skipCoverOnRetry: boolean;
  createdBookId: string | null;
  createdEditionId: string | null;
  createdBookTitle: string | null;
  attachedExisting: boolean;
  conflict: BulkConflict | null;
  pendingAction: BulkImportAction;
  validationErrors: string[];
}

export function revokeItemPreviewUrl(item: Pick<BulkPdfItem, "pdfCover">): void {
  const url = item.pdfCover?.previewUrl;
  if (url && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(url);
  }
}

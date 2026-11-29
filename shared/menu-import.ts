export type MenuCategoryChange = {
  key: string;
  name: string;
  parent: string;
  categoryId: string;
};

export type MenuImportIssue = {
  message: string;
  rows: Array<{ row: number; item: string }>;
};

export type MenuImportCategory = {
  key: string;
  sourceName: string;
  sourceParent: string;
  name: string;
  parent: string;
  count: number;
};

export type MenuImportReview = {
  created: number;
  updated: number;
  reactivated: number;
  skipped: number;
  failed: number;
  categoriesCreated: number;
  categories: MenuImportCategory[];
  newCategories: Array<{ name: string; parent: string }>;
  choices: Array<{ id: string; label: string }>;
  categoryIssues: MenuImportIssue[];
  errors: string[];
  reviewToken: string;
};

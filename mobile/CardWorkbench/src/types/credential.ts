export type CredentialCategory = {
  id: string;
  name: string;
  color: string;
  tint: string;
  icon: string;
  sortOrder: number;
};

export type CredentialBinding = { kind: 'email' | 'phone' | 'wechat' | 'qq'; value: string };

export type CredentialSecret = {
  account: string;
  password: string;
  email: string;
  nickname: string;
  website: string;
  notes: string;
  tags: string[];
  /** Explicit sign-in relationships; absent in legacy encrypted records. */
  bindings?: CredentialBinding[];
};

export type CredentialEntry = CredentialSecret & {
  id: string;
  platformName: string;
  categoryId: string;
  categoryName: string;
  categoryColor: string;
  categoryTint: string;
  categoryIcon: string;
  icon: string;
  createdAt: string;
  updatedAt: string;
};

export type SaveCredentialInput = {
  id?: string;
  platformName: string;
  categoryId: string;
  icon: string;
  secret: CredentialSecret;
};

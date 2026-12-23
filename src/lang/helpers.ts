import en from "./locale/en";

/** A UI string, with `${name}` placeholders filled in from `params`. */
export function t(str: keyof typeof en, params: Record<string, unknown> = {}): string {
    return en[str].replace(/\$\{(\w+)\}/g, (placeholder, name: string) =>
        name in params ? String(params[name]) : placeholder,
    );
}

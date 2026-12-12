"use client";

// The module a lazy load of the menu imports, and nothing else imports. A bundler then splits the menu
// into a chunk of its own when nothing in the app imports it statically, and keeps quiet when
// something does: a lazy import of menu.tsx itself, beside a static one, warns that the split does
// nothing (spoonjoy/spoonjoy-v2#1074).
export * from "~/components/ouro/menu/menu";

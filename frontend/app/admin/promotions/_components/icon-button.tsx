export function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label.split(' ')[0]}
      className="flex h-8 w-8 items-center justify-center text-muted-foreground transition-transform duration-150 ease-out hover:bg-secondary hover:text-foreground active:scale-[0.97] [&_svg]:h-4 [&_svg]:w-4 [&_svg]:stroke-[1.5]"
    >
      {children}
    </button>
  );
}

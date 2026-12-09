/* Pad Test is loaded at 0x80010000, where PlayStation programs start; _start is the first thing in it. */
ENTRY(_start)
SECTIONS
{
    . = 0x80010000;
    .text : { *(.text.start) *(.text .text.*) }
    .rodata : { *(.rodata .rodata.*) }
    .data : { *(.data .data.*) *(.sdata .sdata.*) }
    __bss_start = .;
    .bss : { *(.sbss .sbss.*) *(.bss .bss.*) *(COMMON) }
    __bss_end = .;
    /DISCARD/ : { *(.MIPS.abiflags) *(.reginfo) *(.pdr) *(.comment) *(.note*) *(.eh_frame*) *(.gnu.attributes) *(.mdebug*) }
}

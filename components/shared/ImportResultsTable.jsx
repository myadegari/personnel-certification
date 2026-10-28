"use client";

import { useEffect, useState } from "react";
import {
  flexRender,
  getCoreRowModel,
  getPaginationRowModel,
  useReactTable,
} from "@tanstack/react-table";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import TablePager from "@/components/shared/TablePager";
import { toPersianDigits } from "@/lib/persian-date";

/**
 * Paginated results table for the Excel import dialogs: TanStack Table +
 * the shadcn table primitives (the same combination the admin tables use),
 * with the shared RTL TablePager underneath.
 *
 * Only one page of rows is rendered at a time, so a 30+ row dry-run no longer
 * floods the dialog (whose shell is overflow-hidden), and the errors column
 * wraps instead of stretching the table sideways.
 */
export default function ImportResultsTable({
  data,
  columns,
  pageSize = 8,
  emptyMessage = "نتیجه‌ای برای نمایش نیست",
}) {
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize });

  // A new dry-run/commit result replaces the dataset: jump back to page 1.
  useEffect(() => {
    setPagination((prev) => (prev.pageIndex === 0 ? prev : { ...prev, pageIndex: 0 }));
  }, [data]);

  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data,
    columns,
    state: { pagination },
    onPaginationChange: setPagination,
    getCoreRowModel: getCoreRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });

  const rows = table.getRowModel().rows;
  const { pageIndex, pageSize: currentPageSize } = table.getState().pagination;
  const total = data.length;
  const from = total === 0 ? 0 : pageIndex * currentPageSize + 1;
  const to = Math.min(total, (pageIndex + 1) * currentPageSize);

  return (
    <div className="space-y-2">
      <div className="max-h-72 overflow-auto rounded-md border">
        <Table>
          <TableHeader className="sticky top-0 z-10 [&_th]:bg-muted/50">
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <TableHead key={header.id}>
                    {flexRender(header.column.columnDef.header, header.getContext())}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {rows.length ? (
              rows.map((row) => (
                <TableRow key={row.id}>
                  {row.getVisibleCells().map((cell) => (
                    <TableCell key={cell.id}>
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell
                  colSpan={columns.length}
                  className="h-24 text-center text-muted-foreground"
                >
                  {emptyMessage}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
      {total > 0 && (
        <>
          <p className="text-center text-xs text-muted-foreground">
            نمایش ردیف‌های {toPersianDigits(String(from))} تا {toPersianDigits(String(to))} از{" "}
            {toPersianDigits(String(total))}
          </p>
          <TablePager
            page={pageIndex + 1}
            pageCount={table.getPageCount()}
            onPrev={() => table.previousPage()}
            onNext={() => table.nextPage()}
            canPrev={table.getCanPreviousPage()}
            canNext={table.getCanNextPage()}
          />
        </>
      )}
    </div>
  );
}
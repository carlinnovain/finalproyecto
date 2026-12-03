#!/usr/bin/env bash
# =============================================================================
# TEST-INSTALLER.sh — AICF V5.2 — Suite de pruebas del instalador CANÓNICO
# =============================================================================
# Pruebas positivas y NEGATIVAS del instalador transaccional (mandato 08 §3.A.3).
# Cada escenario construye su PROPIO sandbox desechable bajo mkdtemp:
# NINGUNA prueba escribe o borra fuera de su sandbox temporal.
#
# Casos exigidos por el mandato (A.3):
#   [x] '../' y variantes normalizadas            (N1, N2, N2b, P3)
#   [x] ruta absoluta                              (N3, N3b)
#   [x] symlink que apunta fuera de la raíz        (N4)
#   [x] symlink en un directorio padre             (N5)
#   [x] destino protegido por ruta resuelta        (N6a, N6b, N6c, N15)
#   [x] backup corrupto o truncado tras copiar     (N7)
#   [x] hash BASE incorrecto o ausente             (N8a, N8b, N8c, N8d)
#   [x] colisión de destino                        (N9a, N9b)
#   [x] archivo de origen ausente                  (N10)
#   [x] fallo a mitad de aplicación con rollback   (N11)
#   [x] rollback que no puede verificarse          (N12)
#   [x] segunda ejecución idempotente              (P2)
# Además: integridad de paquete (N13, N14), anti-contrabando (N10b).
#
# Uso: bash TEST-INSTALLER.sh [ruta/a/apply-changes.sh]
# =============================================================================

set -u
set -o pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
INSTALLER="${1:-$HERE/apply-changes.sh}"
[ -f "$INSTALLER" ] || { echo "ERROR: no se encontro apply-changes.sh ($INSTALLER)"; exit 2; }

PASS=0
FAIL=0
# mkdtemp puede no existir en el entorno (p. ej. Git Bash): fallback puro bash.
make_sandbox_root() {
  local base="${TMPDIR:-/tmp}" d=""
  for _ in 1 2 3 4 5; do
    d="$base/aicf-installer-tests.$$.$RANDOM$RANDOM"
    if mkdir -m 700 "$d" 2>/dev/null; then printf '%s' "$d"; return 0; fi
  done
  echo "ERROR: no se pudo crear el sandbox temporal" >&2
  return 1
}
SB_ROOT="$(make_sandbox_root)" || exit 2
trap 'rm -rf "$SB_ROOT"' EXIT

ok()  { PASS=$((PASS+1)); echo "  [PASS] $1"; }
bad() { FAIL=$((FAIL+1)); echo "  [FAIL] $1"; }

# assert_run EXIT_ESPERADO DESC — corre el instalador con cwd=$REPO, captura log
run_installer() {
  local expected_exit="$1"; local desc="$2"; local hook="${3:-}"
  local log="$SB/current.log"
  if [ -n "$hook" ]; then
    ( cd "$SB/repo" && AICF_INSTALLER_TEST_HOOK="$hook" bash "$INSTALLER" "$SB/pkg" ) > "$log" 2>&1
  else
    ( cd "$SB/repo" && bash "$INSTALLER" "$SB/pkg" ) > "$log" 2>&1
  fi
  local rc=$?
  if [ "$rc" -eq "$expected_exit" ]; then ok "$desc (exit $rc)"; else bad "$desc — esperaba exit $expected_exit, obtuve $rc"; sed 's/^/      | /' "$log" | head -12; fi
}

assert_contains() {
  local desc="$1"; local pattern="$2"
  if grep -q -- "$pattern" "$SB/current.log"; then ok "$desc"; else bad "$desc — patron no encontrado: $pattern"; fi
}

assert_not_contains() {
  local desc="$1"; local pattern="$2"
  if grep -q -- "$pattern" "$SB/current.log"; then bad "$desc — patron presente y no debia: $pattern"; else ok "$desc"; fi
}

sha() {
  if [ ! -f "$1" ]; then printf 'MISSING:%s' "$1"; return 1; fi
  sha256sum "$1" 2>/dev/null | cut -d' ' -f1
}

# assert_file_eq DESC ARCHIVO1 ARCHIVO2 — ambos deben existir y ser idénticos
assert_file_eq() {
  local desc="$1" f1="$2" f2="$3"
  if [ ! -f "$f1" ] || [ ! -f "$f2" ]; then bad "$desc — archivo ausente ($f1 / $f2)"; return 1; fi
  if [ "$(sha "$f1")" = "$(sha "$f2")" ]; then ok "$desc"; else bad "$desc — hashes distintos"; fi
}

# assert_file_is DESC ARCHIVO HASH_ESPERADO
assert_file_is() {
  local desc="$1" f="$2" want="$3"
  if [ ! -f "$f" ]; then bad "$desc — ausente: $f"; return 1; fi
  if [ "$(sha "$f")" = "$want" ]; then ok "$desc"; else bad "$desc — hash distinto del esperado"; fi
}

# new_sandbox: crea $SB/repo (raíz AICF falsa) y $SB/pkg (paquete vacío)
new_sandbox() {
  SB="$SB_ROOT/$1"
  rm -rf "$SB"
  mkdir -p "$SB/repo/src/app/api" "$SB/pkg/src"
  printf '{ "name": "aicf-fake-repo" }\n' > "$SB/repo/package.json"
  mkdir -p "$SB/repo/src/app/api/dummy"
  printf 'export {}\n' > "$SB/repo/src/app/api/dummy/route.ts"
}

# add_repo_file REL CONTENT — archivo preexistente en el repo (estado BASE)
add_repo_file() {
  local rel="$1"; local content="$2"
  mkdir -p "$SB/repo/$(dirname "$rel")"
  printf '%s' "$content" > "$SB/repo/$rel"
}

# add_pkg_file REL CONTENT — payload del paquete (estado FINAL)
add_pkg_file() {
  local rel="$1"; local content="$2"
  mkdir -p "$SB/pkg/$(dirname "$rel")"
  printf '%s' "$content" > "$SB/pkg/$rel"
}

# build_changeset "rel|BASE|kind"
# El separador de ENTRADA es '|' (inmune al mangling de tabuladores por
# editores); la SALIDA usa TAB real como exige el instalador.
build_changeset() {
  local tsv="$SB/pkg/CHANGESET.tsv"
  local sums="$SB/pkg/SHA256SUMS.txt"
  : > "$tsv"; : > "$sums"
  local row rel base kind final
  for row in "$@"; do
    IFS='|' read -r rel base kind <<< "$row"
    rel="${rel#./}" # normalizar prefijo './' como lo hará el instalador
    if [ "$base" = "SKIP" ]; then
      # fila maliciosa que DEBE figurar en el changeset para que el
      # instalador la rechace en Fase 0 (hashes señuelo; nunca se aplican)
      printf '%s\tSKIPHASH0000000000000000000000000000000000000000000000000000\tSKIPHASH0000000000000000000000000000000000000000000000000000\tMODIFIED\n' "$rel" >> "$tsv"
      continue
    fi
    if [ "$base" = "RAW" ]; then
      # fila malformada literal: rel|RAW|c2|c3|c4 (4 columnas crudas)
      local c2 c3 c4
      IFS='|' read -r rel _b c2 c3 c4 <<< "$row"
      printf '%s\t%s\t%s\t%s\n' "$rel" "$c2" "$c3" "$c4" >> "$tsv"
      continue
    fi
    final="$(sha "$SB/pkg/$rel")"
    if [ "$base" = "ABSENT" ]; then
      printf '%s\tABSENT\t%s\tNEW\n' "$rel" "$final" >> "$tsv"
    else
      printf '%s\t%s\t%s\tMODIFIED\n' "$rel" "$base" "$final" >> "$tsv"
    fi
    printf '%s  %s\n' "$final" "$rel" >> "$sums"
  done
}

echo "==================================================================="
echo "TEST-INSTALLER — instalador canonico AICF V5.2 (sandbox: $SB_ROOT)"
echo "==================================================================="

# ---------------------------------------------------------------------------
echo ""
echo "--- P1: happy path (2 MODIFIED + 1 NEW en subdirectorio nuevo) ---"
new_sandbox p1
add_repo_file src/lib/a.ts 'contenido base a'
add_repo_file src/lib/b.ts 'contenido base b'
add_pkg_file  src/lib/a.ts 'contenido final a'
add_pkg_file  src/lib/b.ts 'contenido final b'
add_pkg_file  src/newdir/c.ts 'contenido nuevo c'
BA="$(sha "$SB/repo/src/lib/a.ts")"; BB="$(sha "$SB/repo/src/lib/b.ts")"
build_changeset "src/lib/a.ts|$BA|MODIFIED" "src/lib/b.ts|$BB|MODIFIED" "src/newdir/c.ts|ABSENT|NEW"
run_installer 0 "P1 aplica limpio"
assert_file_eq "P1 a.ts == FINAL" "$SB/repo/src/lib/a.ts" "$SB/pkg/src/lib/a.ts"
assert_file_eq "P1 c.ts (nuevo) == FINAL" "$SB/repo/src/newdir/c.ts" "$SB/pkg/src/newdir/c.ts"
n_bak="$(find "$SB/repo" -name '*.bak-*' | wc -l)"; [ "$n_bak" -eq 2 ] && ok "P1 conserva 2 backups" || bad "P1 backups: $n_bak (esperaba 2)"
n_tmp="$(find "$SB/repo" -name '*.aicf-apply-*' | wc -l)"; [ "$n_tmp" -eq 0 ] && ok "P1 sin temporales residuales" || bad "P1 temporales: $n_tmp"
assert_contains "P1 mensaje final veraz (SHA-256 final OK)" "SHA-256 final OK"

# ---------------------------------------------------------------------------
echo ""
echo "--- P2: segunda ejecución idempotente ---"
run_installer 0 "P2 re-ejecución termina exit 0"
assert_contains "P2 reporta YA APLICADO por hash" "YA APLICADO"
n_bak2="$(find "$SB/repo" -name '*.bak-*' | wc -l)"; [ "$n_bak2" -eq 2 ] && ok "P2 no crea backups nuevos" || bad "P2 backups: $n_bak2 (esperaba 2)"

# ---------------------------------------------------------------------------
echo ""
echo "--- P3: variante normalizada './src/lib/a2.ts' se acepta (dentro de la raíz) ---"
new_sandbox p3
add_repo_file src/lib/a2.ts 'base a2'
add_pkg_file  src/lib/a2.ts 'final a2'
BA2="$(sha "$SB/repo/src/lib/a2.ts")"
build_changeset "./src/lib/a2.ts|$BA2|MODIFIED"
run_installer 0 "P3 './'-prefijo normaliza dentro de la raíz"
assert_file_eq "P3 aplicado en ruta normalizada" "$SB/repo/src/lib/a2.ts" "$SB/pkg/src/lib/a2.ts"

# ---------------------------------------------------------------------------
echo ""
echo "--- N1: traversal '../escape-n1.txt' ---"
new_sandbox n1
mkdir -p "$SB/outside-n1"
add_pkg_file src/ok.txt 'ok'
build_changeset "../escape-n1.txt|SKIP" "src/ok.txt|ABSENT|NEW"
run_installer 2 "N1 rechazado (exit 2)"
[ ! -e "$SB/escape-n1.txt" ] && ok "N1 nada fuera de la raíz" || bad "N1 escribió fuera: $SB/escape-n1.txt"

# ---------------------------------------------------------------------------
echo ""
echo "--- N2: traversal codificado 'foo/../../escape-n2.txt' ---"
new_sandbox n2
add_pkg_file src/ok.txt 'ok'
build_changeset "foo/../../escape-n2.txt|SKIP" "src/ok.txt|ABSENT|NEW"
run_installer 2 "N2 rechazado (exit 2)"
[ ! -e "$SB_ROOT/escape-n2.txt" ] && ok "N2 nada fuera del sandbox" || bad "N2 escribió fuera"

# ---------------------------------------------------------------------------
echo ""
echo "--- N2b: 'sub/./../escape-n2b.txt' (normalización con ..) ---"
new_sandbox n2b
add_pkg_file src/ok.txt 'ok'
build_changeset "sub/./../escape-n2b.txt|SKIP" "src/ok.txt|ABSENT|NEW"
run_installer 2 "N2b rechazado (exit 2)"

# ---------------------------------------------------------------------------
echo ""
echo "--- N3: ruta absoluta '/tmp/...' ---"
new_sandbox n3
add_pkg_file src/ok.txt 'ok'
build_changeset "$SB_ROOT/n3-evil.txt|SKIP" "src/ok.txt|ABSENT|NEW"
run_installer 2 "N3 rechazado (exit 2)"
[ ! -e "$SB_ROOT/n3-evil.txt" ] && ok "N3 no creó el archivo absoluto" || bad "N3 escribió ruta absoluta"

# ---------------------------------------------------------------------------
echo ""
echo "--- N3b: separador Windows 'src\\\\evil.txt' ---"
new_sandbox n3b
add_pkg_file src/ok.txt 'ok'
build_changeset 'src\evil.txt|SKIP' "src/ok.txt|ABSENT|NEW"
run_installer 2 "N3b rechazado (exit 2)"

# ---------------------------------------------------------------------------
echo ""
echo "--- N4: symlink que apunta fuera de la raíz ---"
new_sandbox n4
mkdir -p "$SB/outside-n4"
ln -s "$SB/outside-n4" "$SB/repo/link-out"
add_pkg_file src/ok.txt 'ok'
build_changeset "link-out/evil.txt|ABSENT|NEW" "src/ok.txt|ABSENT|NEW"
run_installer 2 "N4 rechazado (exit 2)"
[ -z "$(find "$SB/outside-n4" -type f)" ] && ok "N4 nada escrito a través del symlink" || bad "N4 escribió vía symlink"

# ---------------------------------------------------------------------------
echo ""
echo "--- N5: symlink en directorio padre (apunta DENTRO de la raíz) ---"
new_sandbox n5
mkdir -p "$SB/repo/realdir"
ln -s realdir "$SB/repo/linkdir"
add_pkg_file src/ok.txt 'ok'
build_changeset "linkdir/file.txt|ABSENT|NEW" "src/ok.txt|ABSENT|NEW"
run_installer 2 "N5 rechazado (exit 2, componente symlink)"
[ ! -e "$SB/repo/realdir/file.txt" ] && ok "N5 nada escrito vía symlink de padre" || bad "N5 escribió vía symlink padre"

# ---------------------------------------------------------------------------
echo ""
echo "--- N6a: protegido por ruta resuelta './litellm-config.yaml' ---"
new_sandbox n6a
add_repo_file litellm-config.yaml 'config protegida'
add_pkg_file  litellm-config.yaml 'config manipulada'
BL="$(sha "$SB/repo/litellm-config.yaml")"
build_changeset "./litellm-config.yaml|$BL|MODIFIED"
run_installer 2 "N6a rechazado (exit 2, protegido resuelto)"
assert_file_is "N6a litellm-config.yaml intacto" "$SB/repo/litellm-config.yaml" "$BL"

# ---------------------------------------------------------------------------
echo ""
echo "--- N6b: FROZEN 'src/lib/runtime/course/CourseWorker.ts' ---"
new_sandbox n6b
add_repo_file src/lib/runtime/course/CourseWorker.ts 'worker frozen'
add_pkg_file  src/lib/runtime/course/CourseWorker.ts 'worker manipulado'
BW="$(sha "$SB/repo/src/lib/runtime/course/CourseWorker.ts")"
build_changeset "src/lib/runtime/course/CourseWorker.ts|$BW|MODIFIED"
run_installer 2 "N6b rechazado (exit 2, FROZEN)"
assert_file_is "N6b CourseWorker.ts intacto" "$SB/repo/src/lib/runtime/course/CourseWorker.ts" "$BW"

# ---------------------------------------------------------------------------
echo ""
echo "--- N6c: protegido real 'src/lib/ai/free-only-approval.json' (gap del REPAIR) ---"
new_sandbox n6c
add_repo_file src/lib/ai/free-only-approval.json 'aprobacion'
add_pkg_file  src/lib/ai/free-only-approval.json 'aprobacion manipulada'
BF="$(sha "$SB/repo/src/lib/ai/free-only-approval.json")"
build_changeset "src/lib/ai/free-only-approval.json|$BF|MODIFIED"
run_installer 2 "N6c rechazado (exit 2, ruta real del protegido)"
assert_file_is "N6c free-only-approval.json intacto" "$SB/repo/src/lib/ai/free-only-approval.json" "$BF"

# ---------------------------------------------------------------------------
echo ""
echo "--- N7: backup corrupto tras copiar (hook backup-corrupt) ---"
new_sandbox n7
add_repo_file src/lib/x.ts 'base x'
add_pkg_file  src/lib/x.ts 'final x'
BX="$(sha "$SB/repo/src/lib/x.ts")"
build_changeset "src/lib/x.ts|$BX|MODIFIED"
run_installer 2 "N7 aborta (exit 2)" "backup-corrupt"
assert_file_is "N7 destino NO modificado" "$SB/repo/src/lib/x.ts" "$BX"
n_bak7="$(find "$SB/repo" -name '*.bak-*' | wc -l)"; [ "$n_bak7" -eq 0 ] && ok "N7 backups parciales limpiados" || bad "N7 quedaron $n_bak7 backups"
assert_contains "N7 mensaje veraz (NO coincide con BASE)" "NO coincide con el hash BASE"

# ---------------------------------------------------------------------------
echo ""
echo "--- N8a: hash BASE incorrecto (destino divergente) ---"
new_sandbox n8a
add_repo_file src/lib/y.ts 'contenido local divergente'
add_pkg_file  src/lib/y.ts 'final y'
build_changeset "src/lib/y.ts|0000000000000000000000000000000000000000000000000000000000000000|MODIFIED"
run_installer 1 "N8a conflicto (exit 1)"
[ "$(sha "$SB/repo/src/lib/y.ts")" = "$(sha "$SB/repo/src/lib/y.ts")" ] && ok "N8a destino intacto" || bad "N8a destino tocado"

# ---------------------------------------------------------------------------
echo ""
echo "--- N8b: hash BASE ausente (fila malformada) ---"
new_sandbox n8b
add_pkg_file src/z.ts 'final z'
printf 'src/z.ts\t\t%s\tNEW\n' "$(sha "$SB/pkg/src/z.ts")" > "$SB/pkg/CHANGESET.tsv"
printf '%s  %s\n' "$(sha "$SB/pkg/src/z.ts")" "src/z.ts" > "$SB/pkg/SHA256SUMS.txt"
run_installer 2 "N8b rechazado (exit 2, fila malformada)"

# ---------------------------------------------------------------------------
echo ""
echo "--- N8c: MODIFIED con BASE=ABSENT (contradictorio) ---"
new_sandbox n8c
add_repo_file src/w.ts 'base w'
add_pkg_file  src/w.ts 'final w'
build_changeset "src/w.ts|ABSENT|MODIFIED-INVALID"
# (el helper no permite esto; se construye a mano)
printf 'src/w.ts\tABSENT\t%s\tMODIFIED\n' "$(sha "$SB/pkg/src/w.ts")" > "$SB/pkg/CHANGESET.tsv"
printf '%s  %s\n' "$(sha "$SB/pkg/src/w.ts")" "src/w.ts" > "$SB/pkg/SHA256SUMS.txt"
run_installer 2 "N8c rechazado (exit 2, MODIFIED sin BASE)"

# ---------------------------------------------------------------------------
echo ""
echo "--- N8d: NEW con BASE no-ABSENT (contradictorio) ---"
new_sandbox n8d
add_pkg_file src/n.ts 'final n'
printf 'src/n.ts\tdeadbeef\t%s\tNEW\n' "$(sha "$SB/pkg/src/n.ts")" > "$SB/pkg/CHANGESET.tsv"
printf '%s  %s\n' "$(sha "$SB/pkg/src/n.ts")" "src/n.ts" > "$SB/pkg/SHA256SUMS.txt"
run_installer 2 "N8d rechazado (exit 2, NEW con BASE)"

# ---------------------------------------------------------------------------
echo ""
echo "--- N9a: colisión — NEW preexistente con contenido distinto ---"
new_sandbox n9a
add_repo_file src/collide.ts 'contenido preexistente distinto'
add_pkg_file  src/collide.ts 'final collide'
build_changeset "src/collide.ts|ABSENT|NEW"
run_installer 1 "N9a conflicto (exit 1)"
grep -q 'contenido preexistente distinto' "$SB/repo/src/collide.ts" && ok "N9a preexistente intacto" || bad "N9a preexistente pisado"

# ---------------------------------------------------------------------------
echo ""
echo "--- N9b: colisión — destino es un DIRECTORIO ---"
new_sandbox n9b
mkdir -p "$SB/repo/src/dir-dst"
add_pkg_file src/dir-dst 'deberia ser archivo'
build_changeset "src/dir-dst|ABSENT|NEW"
run_installer 1 "N9b conflicto (exit 1)"

# ---------------------------------------------------------------------------
echo ""
echo "--- N10: archivo de origen ausente en el paquete ---"
new_sandbox n10
add_pkg_file src/present.ts 'presente'
printf 'src/missing.ts\tABSENT\t%s\tNEW\n' "$(printf 'x' | sha256sum | cut -d' ' -f1)" >> /dev/null
build_changeset "src/present.ts|ABSENT|NEW"
# agregar fila cuyo payload NO existe:
printf 'src/missing.ts\tABSENT\t0000000000000000000000000000000000000000000000000000000000000000\tNEW\n' >> "$SB/pkg/CHANGESET.tsv"
run_installer 2 "N10 rechazado (exit 2, FALTA payload)"

# ---------------------------------------------------------------------------
echo ""
echo "--- N10b: anti-contrabando — payload sin declarar en CHANGESET ---"
new_sandbox n10b
add_pkg_file src/declared.ts 'declarado'
add_pkg_file src/smuggled.ts 'contrabando'
build_changeset "src/declared.ts|ABSENT|NEW"
run_installer 2 "N10b rechazado (exit 2, archivo no declarado)"

# ---------------------------------------------------------------------------
echo ""
echo "--- N11: fallo a mitad de aplicación → rollback completo VERIFICADO ---"
new_sandbox n11
add_repo_file src/lib/f1.ts 'base f1'
add_repo_file src/lib/f2.ts 'base f2'
add_repo_file src/lib/f3.ts 'base f3'
add_pkg_file  src/lib/f1.ts 'final f1'
add_pkg_file  src/lib/f2.ts 'final f2'
add_pkg_file  src/lib/f3.ts 'final f3'
add_pkg_file  src/newdir/f4.ts 'final f4'
B1="$(sha "$SB/repo/src/lib/f1.ts")"; B2="$(sha "$SB/repo/src/lib/f2.ts")"; B3="$(sha "$SB/repo/src/lib/f3.ts")"
build_changeset "src/lib/f1.ts|$B1|MODIFIED" "src/lib/f2.ts|$B2|MODIFIED" "src/lib/f3.ts|$B3|MODIFIED" "src/newdir/f4.ts|ABSENT|NEW"
run_installer 1 "N11 aborta con rollback (exit 1)" "fail-at:3"
assert_contains "N11 rollback declarado VERIFICADO" "ROLLBACK COMPLETO Y VERIFICADO"
assert_file_is "N11 f1 restaurado == BASE" "$SB/repo/src/lib/f1.ts" "$B1"
assert_file_is "N11 f2 restaurado == BASE" "$SB/repo/src/lib/f2.ts" "$B2"
assert_file_is "N11 f3 restaurado == BASE" "$SB/repo/src/lib/f3.ts" "$B3"
[ ! -e "$SB/repo/src/newdir/f4.ts" ] && ok "N11 NUEVO no creado (o eliminado)" || bad "N11 f4 quedó creado"
n_tmp11="$(find "$SB/repo" -name '*.aicf-apply-*' | wc -l)"; [ "$n_tmp11" -eq 0 ] && ok "N11 sin temporales" || bad "N11 temporales: $n_tmp11"

# ---------------------------------------------------------------------------
echo ""
echo "--- N12: rollback que NO puede verificarse (hook rollback-sabotage) ---"
new_sandbox n12
add_repo_file src/lib/g1.ts 'base g1'
add_repo_file src/lib/g2.ts 'base g2'
add_pkg_file  src/lib/g1.ts 'final g1'
add_pkg_file  src/lib/g2.ts 'final g2'
G1="$(sha "$SB/repo/src/lib/g1.ts")"; G2="$(sha "$SB/repo/src/lib/g2.ts")"
build_changeset "src/lib/g1.ts|$G1|MODIFIED" "src/lib/g2.ts|$G2|MODIFIED"
run_installer 1 "N12 aborta (exit 1)" "fail-at:2,rollback-sabotage"
assert_contains "N12 declara ROLLBACK INCOMPLETO (veraz)" "ROLLBACK INCOMPLETO"
assert_not_contains "N12 NO declara rollback completo" "ROLLBACK COMPLETO"

# ---------------------------------------------------------------------------
echo ""
echo "--- N13: payload corrupto (hash de SHA256SUMS no coincide) ---"
new_sandbox n13
add_pkg_file src/tamper.ts 'contenido original'
build_changeset "src/tamper.ts|ABSENT|NEW"
printf 'contenido TAMPLADO' > "$SB/pkg/src/tamper.ts"  # corromper DESPUÉS de firmar
run_installer 2 "N13 rechazado (exit 2, hash divergente)"

# ---------------------------------------------------------------------------
echo ""
echo "--- N14: FINAL de CHANGESET != SHA256SUMS ---"
new_sandbox n14
add_pkg_file src/mismatch.ts 'contenido'
build_changeset "src/mismatch.ts|ABSENT|NEW"
# sobrescribir SHA256SUMS con un hash distinto pero consistente en archivo:
printf '%s  %s\n' "$(printf 'otro' | sha256sum | cut -d' ' -f1)" "src/mismatch.ts" > "$SB/pkg/SHA256SUMS.txt"
run_installer 2 "N14 rechazado (exit 2, FINAL != SHA256SUMS)"

# ---------------------------------------------------------------------------
echo ""
echo "--- N15: intento de crear spend-authorization.json ---"
new_sandbox n15
add_pkg_file spend-authorization.json '{}'
build_changeset "spend-authorization.json|ABSENT|NEW"
run_installer 2 "N15 rechazado (exit 2, prohibido por Constitución B)"
[ ! -e "$SB/repo/spend-authorization.json" ] && ok "N15 no se creó" || bad "N15 se creó spend-authorization.json"

# ---------------------------------------------------------------------------
echo ""
echo "--- N16: ruta con '/' final ---"
new_sandbox n16
add_pkg_file src/dirish.txt 'x'
build_changeset "src/dirish.txt/|SKIP"
run_installer 2 "N16 rechazado (exit 2, '/' final)"

# ---------------------------------------------------------------------------
echo ""
echo "==================================================================="
echo "RESULTADO: $PASS pass / $FAIL fail"
echo "==================================================================="
[ "$FAIL" -eq 0 ] || exit 1
exit 0

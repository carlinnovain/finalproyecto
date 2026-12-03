#!/usr/bin/env bash
# =============================================================================
# apply-changes.sh — AICF V5.2 — INSTALADOR CANÓNICO TRANSACCIONAL (2026-12-02)
# =============================================================================
# Implementación canónica única para entregas de changesets a AICF V5.2.
# Parte del instalador del REPAIR (transaccional 5 fases, idempotencia por
# hash) y lo endurece con los requisitos del mandato 08 §3.A.1:
#
#   1. CONTENCIÓN REAL DE RUTAS: la raíz autorizada se canonicaliza con
#      pwd -P; cada destino se resuelve componente a componente RECHAZANDO
#      symlinks en cualquier componente del destino y verificando la
#      pertenencia del resultado a la raíz canónica (comparación robusta
#      por prefijo de directorio, no por patrones de texto). Se rechazan
#      además, léxicamente y antes de tocar nada: rutas absolutas,
#      cualquier componente '..', separador '\' y '/' final.
#   2. BACKUP VERIFICADO: tras crear cada backup se calcula su SHA-256 y se
#      compara con el hash BASE esperado del archivo original. Si falta el
#      hash, no coincide o no puede calcularse, se ABORTA antes de modificar
#      ningún destino.
#   3. APLICACIÓN TRANSACCIONAL: cada paso se registra; si cualquier
#      operación falla, se restauran los archivos ya modificados y se
#      VERIFICA el hash de cada restaurado contra su BASE. Nunca se declara
#      un rollback exitoso sin haberlo verificado.
#   4. PRECONDICIONES: todos los archivos, hashes, rutas, permisos, destinos
#      protegidos y colisiones se validan ANTES de la primera escritura.
#   5. MENSAJES VERACES: "verificado", "completo" o "restaurado" solo
#      aparecen cuando la verificación correspondiente se ejecutó y pasó.
#
# Uso:  bash apply-changes.sh /ruta/donde/extrajiste/el/zip
#
# GANCHOS DE PRUEBA (SOLO TESTS — no usar en producción):
#   AICF_INSTALLER_TEST_HOOK=backup-corrupt    corrompe el primer backup tras
#                                              crearlo (prueba: backup
#                                              corrupto) — aborta en Fase C.
#   AICF_INSTALLER_TEST_HOOK=fail-at:N         simula fallo al aplicar el
#                                              archivo N-ésimo (prueba:
#                                              rollback completo verificado).
#   AICF_INSTALLER_TEST_HOOK=rollback-sabotage corrompe un backup justo antes
#                                              del rollback (prueba: rollback
#                                              que no puede verificarse).
#   Cada activación imprime líneas marcadas [TEST-HOOK] para que la corrida
#   sea auto-identificable como inyección de fallos.
#
# GARANTÍAS:
#   - Un CHANGESET manipulado NUNCA escribe fuera de la raíz del repositorio
#     (contención realpath + rechazo de symlinks + precheck léxico).
#   - No sobrescribe archivos locales divergentes (conflicto → nada se toca).
#   - No elimina archivos preexistentes (solo .tmp propios y NUEVOS creados
#     por esta misma ejecución durante un rollback).
#   - No modifica FROZEN 8/8, free-only-approval.json, FreeOnlyRoutingGuard,
#     PoolMutationGuard, litellm-config.yaml, .env, spend-authorization.json,
#     .git/, secrets/, node_modules/ ni MIGRATION-METADATA/ — la protección
#     se evalúa sobre la ruta RESUELTA, no solo por nombre literal.
#   - No hace commits, tags, push ni despliegues (ninguna operación git).
#   - Los backups se CONSERVAN tras una aplicación exitosa (evidencia).
# =============================================================================

set -u
set -o pipefail

STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_SUFFIX=".bak-$STAMP"
TMP_SUFFIX=".aicf-apply-$$"

# --- Helpers -------------------------------------------------------------------

die() {
  echo "ERROR: $*" >&2
  exit 2
}

sha_of() {
  # SHA-256 de un archivo, o cadena vacía si no existe / no se puede leer.
  [ -f "$1" ] || return 0
  sha256sum "$1" 2>/dev/null | cut -d' ' -f1
}

# hook_has NOMBRE — true si el gancho de prueba NOMBRE está activo.
# Los ganchos se separan por comas en AICF_INSTALLER_TEST_HOOK para permitir
# combinaciones (p. ej. "fail-at:2,rollback-sabotage"). SOLO para pruebas.
hook_has() {
  case ",${AICF_INSTALLER_TEST_HOOK:-}," in
    *",$1,"*) return 0 ;;
  esac
  return 1
}

# --- Fase 0: definición de rutas protegidas ------------------------------------
# Protección evaluada sobre la ruta relativa NORMALIZADA (sin './', sin '..',
# derivada del recorrido resuelto), de modo que './litellm-config.yaml' o
# 'sub/./litellm-config.yaml' se detectan igual que 'litellm-config.yaml'.
# Las rutas usan las UBICACIONES REALES del repositorio (el instalador del
# REPAIR protegía 'free-only-approval.json' a nivel raíz, pero el archivo
# real vive en src/lib/ai/ — corregido aquí).

PROTECTED_EXACT=(
  # FROZEN 8/8 (MIGRATION-METADATA/frozen-hashes.txt)
  "src/lib/runtime/course/PremiumQualityGate.ts"
  "src/lib/runtime/course/AssessmentBuilder.ts"
  "src/lib/runtime/course/ResearchEngine.ts"
  "src/lib/runtime/course/commercial/CommercialReadinessScorer.ts"
  "src/lib/runtime/course/commercial/PremiumRubric16.ts"
  "src/lib/runtime/course/QualityChecks.ts"
  "src/lib/runtime/course/CourseWorker.ts"
  "src/lib/runtime/course/ContentGenerator.ts"
  # Resto de archivos protegidos (informe Fase 0/1 §2.3)
  "src/lib/ai/free-only-approval.json"
  "src/lib/ai/FreeOnlyRoutingGuard.ts"
  "src/lib/ai/PoolMutationGuard.ts"
  "litellm-config.yaml"
  ".env"
  # Nunca se puede autorizar gasto desde un changeset (Constitución B)
  "spend-authorization.json"
)
PROTECTED_SUBSTR=(
  ".git/"
  "secrets/"
  "/.env"
  "node_modules/"
  "MIGRATION-METADATA/"
)

rel_is_protected() {
  local rel="$1" pat
  for pat in "${PROTECTED_EXACT[@]}"; do
    [ "$rel" = "$pat" ] && return 0
  done
  for pat in "${PROTECTED_SUBSTR[@]}"; do
    case "$rel" in
      *"$pat"*) return 0 ;;
      "$pat"*) return 0 ;;
    esac
  done
  return 1
}

# --- Argumentos y raíz canónica --------------------------------------------------

if [ "$#" -ne 1 ]; then
  echo "Uso: bash apply-changes.sh /ruta/del/zip/extraido"
  exit 2
fi
SRC="$1"
[ -d "$SRC" ] || die "la ruta del ZIP extraido no existe: $SRC"

# El script debe ejecutarse desde la RAIZ del repositorio AICF.
if [ ! -f "package.json" ] || [ ! -d "src/app/api" ]; then
  die "ejecuta este script desde la RAIZ del repositorio AICF (donde esta package.json)."
fi

# Raíz autorizada CANÓNICA (resuelve cualquier symlink por encima).
ROOT_CANON="$(pwd -P)" || die "no se pudo canonicalizar la raiz del repositorio."
[ -n "$ROOT_CANON" ] || die "raiz canonica vacia."

CHANGESET_TSV="$SRC/CHANGESET.tsv"
SHAFILE="$SRC/SHA256SUMS.txt"
[ -f "$CHANGESET_TSV" ] || die "CHANGESET.tsv no existe en el paquete extraido."
[ -f "$SHAFILE" ] || die "SHA256SUMS.txt no existe en el paquete extraido."

echo "=== AICF V5.2 — instalador canonico transaccional ==="
echo "Raiz del repositorio (canonica): $ROOT_CANON"
echo "Paquete extraido:                $SRC"
echo "Timestamp de backup:             $STAMP"
echo ""

# --- Fase 0: validación léxica + resolución + protección (SIN escrituras) -------

# resolve_rel: valida y resuelve una ruta relativa del changeset.
#   Entrada: $1 = ruta tal como viene en CHANGESET.tsv
#   Salida:  REL_NORM (ruta relativa normalizada, sin './' ni '..')
#            DST_CANON (ruta absoluta canonica bajo ROOT_CANON)
#   Falla (return 1) con mensaje si: absoluta, contiene '..', contiene '\',
#            termina en '/', tiene componente symlink, o escapa de la raíz.
resolve_rel() {
  local raw="$1"
  REL_NORM=""
  DST_CANON=""
  local cur="$ROOT_CANON" part
  local -a parts=()
  # Precheck léxico (fallo rápido, HARD-4a ampliado):
  case "$raw" in
    /*) echo "[CONFLICTO] $raw — ruta ABSOLUTA no permitida."; return 1 ;;
    *\\*) echo "[CONFLICTO] $raw — separador '\\' no permitido."; return 1 ;;
    */) echo "[CONFLICTO] $raw — la ruta termina en '/' (se espera un archivo)."; return 1 ;;
  esac
  IFS='/' read -r -a parts <<< "$raw"
  for part in "${parts[@]}"; do
    if [ -z "$part" ] || [ "$part" = "." ]; then continue; fi
    if [ "$part" = ".." ]; then
      echo "[CONFLICTO] $raw — componente '..' no permitido."
      return 1
    fi
    cur="$cur/$part"
    if [ -L "$cur" ]; then
      echo "[CONFLICTO] $raw — componente SYMLINK en la ruta resuelta: $cur (los symlinks en destinos no estan permitidos)."
      return 1
    fi
    if [ -d "$cur" ]; then
      cur="$(cd "$cur" 2>/dev/null && pwd -P)" || { echo "[CONFLICTO] $raw — no se pudo resolver el directorio $cur."; return 1; }
    fi
    if [ -n "$REL_NORM" ]; then REL_NORM="$REL_NORM/$part"; else REL_NORM="$part"; fi
  done
  [ -n "$REL_NORM" ] || { echo "[CONFLICTO] '$raw' — ruta vacia tras normalizar."; return 1; }
  DST_CANON="$cur"
  # Pertenencia robusta a la raíz canónica:
  case "$DST_CANON" in
    "$ROOT_CANON"|"$ROOT_CANON"/*) : ;;
    *) echo "[CONFLICTO] $raw — la ruta resuelta ($DST_CANON) queda FUERA de la raiz autorizada."; return 1 ;;
  esac
  return 0
}

echo "[Fase 0]   Validacion lexica, resolucion realpath y proteccion de rutas..."

declare -a ROW_PATHS=()   # ruta cruda del TSV (solo para mensajes)
declare -a ROW_RELS=()    # ruta relativa normalizada
declare -a ROW_DSTS=()    # destino canonico
declare -a ROW_BASES=()
declare -a ROW_FINALS=()
declare -a ROW_KINDS=()
row_count=0
reject_count=0

while IFS=$'\t' read -r c_path c_base c_final c_kind || [ -n "${c_path:-}" ]; do
  [ -z "${c_path:-}" ] && continue
  case "$c_path" in \#*) continue ;; esac
  # Campos obligatorios y bien formados (precondición de hashes):
  if [ -z "${c_base:-}" ] || [ -z "${c_final:-}" ] || [ -z "${c_kind:-}" ]; then
    echo "[CONFLICTO] $c_path — fila MALFORMADA (se requieren path, BASE, FINAL y kind no vacios)."
    reject_count=$((reject_count+1))
    continue
  fi
  case "$c_kind" in
    MODIFIED|NEW) : ;;
    *) echo "[CONFLICTO] $c_path — kind no soportado: $c_kind (solo MODIFIED o NEW; fail-closed)."
       reject_count=$((reject_count+1))
       continue ;;
  esac
  if [ "$c_kind" = "MODIFIED" ] && [ "$c_base" = "ABSENT" ]; then
    echo "[CONFLICTO] $c_path — MODIFIED requiere hash BASE (no ABSENT)."
    reject_count=$((reject_count+1))
    continue
  fi
  if [ "$c_kind" = "NEW" ] && [ "$c_base" != "ABSENT" ]; then
    echo "[CONFLICTO] $c_path — NEW requiere BASE=ABSENT."
    reject_count=$((reject_count+1))
    continue
  fi
  if ! resolve_rel "$c_path"; then
    reject_count=$((reject_count+1))
    continue
  fi
  if rel_is_protected "$REL_NORM"; then
    echo "[CONFLICTO] $REL_NORM — ruta PROTEGIDA (evaluada por ruta resuelta: $DST_CANON). Instalacion rechazada."
    reject_count=$((reject_count+1))
    continue
  fi
  ROW_PATHS+=("$c_path")
  ROW_RELS+=("$REL_NORM")
  ROW_DSTS+=("$DST_CANON")
  ROW_BASES+=("$c_base")
  ROW_FINALS+=("$c_final")
  ROW_KINDS+=("$c_kind")
  row_count=$((row_count+1))
done < "$CHANGESET_TSV"

if [ "$reject_count" -gt 0 ]; then
  die "Fase 0: $reject_count fila(s) del changeset rechazada(s) (rutas invalidas o protegidas). Nada se modifica."
fi
if [ "$row_count" -eq 0 ]; then
  die "Fase 0: el changeset no contiene filas validas."
fi
echo "[Fase 0]   OK: $row_count fila(s) validas; 0 rutas invalidas; 0 destinos protegidos; contencion realpath activa (raiz: $ROOT_CANON)."
echo ""

# --- Fase A: integridad del paquete ----------------------------------------------

pkg_bad=0
for i in "${!ROW_RELS[@]}"; do
  rel="${ROW_RELS[$i]}"
  src_file="$SRC/$rel"
  if [ ! -f "$src_file" ]; then
    echo "[PAQUETE]   FALTA   $rel"
    pkg_bad=$((pkg_bad+1))
    continue
  fi
  actual="$(sha_of "$src_file")"
  expected_line="$(awk -v p="$rel" '$2 == p {print $1; exit}' "$SHAFILE")"
  if [ -z "$expected_line" ]; then
    echo "[PAQUETE]   SIN HASH en SHA256SUMS.txt: $rel"
    pkg_bad=$((pkg_bad+1))
  elif [ "$actual" != "$expected_line" ]; then
    echo "[PAQUETE]   HASH DIVERGENTE: $rel"
    pkg_bad=$((pkg_bad+1))
  elif [ "$actual" != "${ROW_FINALS[$i]}" ]; then
    echo "[PAQUETE]   FINAL de CHANGESET.tsv != SHA256SUMS.txt: $rel"
    pkg_bad=$((pkg_bad+1))
  fi
done
# Anti-contrabando: todo archivo de payload bajo $SRC/src debe estar en el changeset.
if [ -d "$SRC/src" ]; then
  while IFS= read -r -d '' f; do
    rel="${f#"$SRC"/}"
    found=0
    for r in "${ROW_RELS[@]}"; do
      [ "$r" = "$rel" ] && { found=1; break; }
    done
    if [ "$found" -eq 0 ]; then
      echo "[PAQUETE]   ARCHIVO NO DECLARADO en CHANGESET.tsv: $rel"
      pkg_bad=$((pkg_bad+1))
    fi
  done < <(find "$SRC/src" -type f -print0 2>/dev/null)
fi
if [ "$pkg_bad" -gt 0 ]; then
  die "integridad del paquete FALLADA ($pkg_bad archivo/s). Nada se modifica."
fi
echo "[Fase A]   Integridad del paquete verificada (SHA-256 de cada payload contra SHA256SUMS.txt; sin archivos sin declarar)."
echo ""

# --- Fase B: prevalidación de TODOS los destinos (SIN escrituras) ----------------

conflicts=0
todo_count=0
already=0

declare -a TODO_IDXS=()

for i in "${!ROW_DSTS[@]}"; do
  rel="${ROW_RELS[$i]}"
  dst="${ROW_DSTS[$i]}"
  base="${ROW_BASES[$i]}"
  final="${ROW_FINALS[$i]}"
  kind="${ROW_KINDS[$i]}"
  if [ -d "$dst" ]; then
    echo "[CONFLICTO] $rel — existe un DIRECTORIO en el destino."
    conflicts=$((conflicts+1))
    continue
  fi
  if [ -e "$dst" ]; then
    h="$(sha_of "$dst")"
    if [ "$h" = "$final" ]; then
      echo "[YA]        $rel — ya contiene el contenido final (hash exacto)."
      already=$((already+1))
    elif [ "$base" != "ABSENT" ] && [ "$h" = "$base" ]; then
      if [ ! -w "$dst" ]; then
        echo "[CONFLICTO] $rel — destino existente SIN permiso de escritura."
        conflicts=$((conflicts+1))
        continue
      fi
      TODO_IDXS+=("$i")
      todo_count=$((todo_count+1))
    else
      if [ "$base" = "ABSENT" ]; then
        echo "[CONFLICTO] $rel — archivo NUEVO preexistente con contenido DIFERENTE al esperado."
      else
        echo "[CONFLICTO] $rel — tu version local DIFIERE del estado base de la entrega (divergente)."
      fi
      conflicts=$((conflicts+1))
    fi
  else
    if [ "$base" = "ABSENT" ]; then
      # Permiso del directorio padre más profundo existente (mkdir es escritura).
      parent="$(dirname "$dst")"
      while [ ! -d "$parent" ] && [ "$parent" != "$ROOT_CANON" ]; do parent="$(dirname "$parent")"; done
      if [ ! -w "$parent" ]; then
        echo "[CONFLICTO] $rel — directorio padre sin permiso de escritura: $parent"
        conflicts=$((conflicts+1))
        continue
      fi
      TODO_IDXS+=("$i")
      todo_count=$((todo_count+1))
    else
      echo "[CONFLICTO] $rel — el archivo MODIFICADO no existe en tu repositorio (se esperaba el estado base)."
      conflicts=$((conflicts+1))
    fi
  fi
done

echo ""
if [ "$conflicts" -gt 0 ]; then
  echo "=== Resultado: CONFLICTO ($conflicts). NO se modifico NINGUN archivo. ==="
  echo "Resuelve los conflictos manualmente (o restaura el estado base) y reejecuta."
  exit 1
fi
if [ "$todo_count" -eq 0 ]; then
  echo "=== Resultado: YA APLICADO (verificado por SHA-256, no por marcadores). ==="
  echo "No se toco ningun archivo ni se creo ningun backup."
  exit 0
fi
echo "[Fase B]   Prevalidacion OK: $todo_count por aplicar, $already ya aplicados, 0 conflictos, permisos verificados."
echo ""

# --- Fase C: backups VERIFICADOS (hash SHA-256 == BASE) --------------------------

declare -a BACKED_UP_IDXS=()
backup_failed=0
for t in "${!TODO_IDXS[@]}"; do
  i="${TODO_IDXS[$t]}"
  dst="${ROW_DSTS[$i]}"
  rel="${ROW_RELS[$i]}"
  base="${ROW_BASES[$i]}"
  if [ -e "$dst" ]; then
    cp "$dst" "$dst$BACKUP_SUFFIX" || { echo "[FALLO]     backup de $rel"; backup_failed=1; continue; }
    if hook_has backup-corrupt; then
      echo "[TEST-HOOK] corruptando backup de $rel (inyeccion de fallos de prueba)."
      printf 'x' >> "$dst$BACKUP_SUFFIX"
    fi
    bh="$(sha_of "$dst$BACKUP_SUFFIX")"
    if [ -z "$bh" ]; then
      echo "[FALLO]     backup de $rel — no se pudo calcular SHA-256 del backup."
      backup_failed=1
      continue
    fi
    if [ "$bh" != "$base" ]; then
      echo "[FALLO]     backup de $rel NO coincide con el hash BASE esperado (esperado $base, obtenido $bh)."
      backup_failed=1
      continue
    fi
    BACKED_UP_IDXS+=("$i")
    echo "[BACKUP]    $rel$BACKUP_SUFFIX (SHA-256 del backup == BASE verificado)"
  fi
done
if [ "$backup_failed" -gt 0 ]; then
  # Limpieza de los backups de ESTA ejecución (aún no ha habido modificaciones).
  for t in "${!TODO_IDXS[@]}"; do
    i="${TODO_IDXS[$t]}"
    dst="${ROW_DSTS[$i]}"
    [ -e "$dst$BACKUP_SUFFIX" ] && rm -f "$dst$BACKUP_SUFFIX"
  done
  die "Fase C: fallo la creacion/verificacion de backups ANTES de aplicar — nada se modifica y los backups parciales de esta ejecucion fueron eliminados."
fi
echo "[Fase C]   Backups creados y verificados contra BASE (SHA-256) en ${#BACKED_UP_IDXS[@]} archivo(s)."
echo ""

# --- Fase D: aplicación con rollback VERIFICADO -----------------------------------

declare -a APPLIED_MODIFIED=()
declare -a CREATED_NEW=()
declare -a TMP_FILES=()

rollback() {
  echo ""
  echo "=== ROLLBACK: restaurando el estado previo de ESTA ejecucion ==="
  local rc=0
  local f b i t u
  if [ "${#CREATED_NEW[@]}" -gt 0 ]; then
    for f in "${CREATED_NEW[@]}"; do
      rm -f "$f" && echo "[ROLLBACK]  eliminado (creado por esta ejecucion): $f" \
        || { echo "[ROLLBACK]  NO se pudo eliminar $f — ELIMINALO MANUALMENTE"; rc=1; }
    done
  fi
  if [ "${#APPLIED_MODIFIED[@]}" -gt 0 ]; then
  for t in "${!APPLIED_MODIFIED[@]}"; do
    f="${APPLIED_MODIFIED[$t]}"
    b="$f$BACKUP_SUFFIX"
    if hook_has rollback-sabotage && [ "$t" -eq 0 ]; then
      echo "[TEST-HOOK] corruptando backup antes de restaurar $f (inyeccion de fallos de prueba)."
      printf 'x' >> "$b"
    fi
    if [ -f "$b" ]; then
      if cp "$b" "$f"; then
        # Verificación del hash restaurado contra BASE (mandato A.1.3):
        local rh="" want=""
        rh="$(sha_of "$f")"
        for u in "${!ROW_DSTS[@]}"; do
          if [ "${ROW_DSTS[$u]}" = "$f" ]; then want="${ROW_BASES[$u]}"; break; fi
        done
        if [ -n "$rh" ] && [ "$rh" = "$want" ]; then
          echo "[ROLLBACK]  restaurado y VERIFICADO (SHA-256 == BASE): $f"
        else
          echo "[ROLLBACK]  restaurado PERO el hash NO coincide con BASE ($f): obtenido ${rh:-<vacio>}, esperado ${want:-?} — RESTAURALO MANUALMENTE."
          rc=1
        fi
      else
        echo "[ROLLBACK]  NO se pudo restaurar $f desde $b — RESTAURALO MANUALMENTE."
        rc=1
      fi
    else
      echo "[ROLLBACK]  backup no encontrado para $f — revisa manualmente."
      rc=1
    fi
  done
  fi
  if [ "${#TMP_FILES[@]}" -gt 0 ]; then
    for t in "${TMP_FILES[@]}"; do
      rm -f "$t"
    done
  fi
  if [ "$rc" -eq 0 ]; then
    echo "=== ROLLBACK COMPLETO Y VERIFICADO: cada archivo restaurado coincide (SHA-256) con su estado BASE. ==="
    echo "    (Los backups de esta ejecucion se CONSERVAN como evidencia.)"
  else
    echo "=== ROLLBACK INCOMPLETO — ATENCION: revisa los mensajes anteriores. ==="
  fi
  exit 1
}

apply_failed=0
applied_n=0
for t in "${!TODO_IDXS[@]}"; do
  i="${TODO_IDXS[$t]}"
  dst="${ROW_DSTS[$i]}"
  rel="${ROW_RELS[$i]}"
  src_file="$SRC/$rel"
  tmp="$dst$TMP_SUFFIX"
  existed_before="no"
  [ -e "$dst" ] && existed_before="yes"

  applied_n=$((applied_n+1))
  if hook_has "fail-at:$applied_n"; then
    echo "[TEST-HOOK] simulando fallo al aplicar el archivo #$applied_n ($rel) — inyeccion de fallos de prueba."
    apply_failed=1
    break
  fi

  mkdir -p "$(dirname "$dst")" || { echo "[FALLO]     mkdir para $rel"; apply_failed=1; break; }
  if ! cp "$src_file" "$tmp"; then
    echo "[FALLO]     copia de $src_file"
    rm -f "$tmp"
    apply_failed=1
    break
  fi
  TMP_FILES+=("$tmp")
  if ! cmp -s "$tmp" "$src_file"; then
    echo "[FALLO]     verificacion de copia para $rel"
    apply_failed=1
    break
  fi
  if ! mv "$tmp" "$dst"; then
    echo "[FALLO]     renombrado en destino de $rel"
    apply_failed=1
    break
  fi
  if [ "$existed_before" = "yes" ]; then
    APPLIED_MODIFIED+=("$dst")
    echo "[OK]        $rel — MODIFICADO (backup: $rel$BACKUP_SUFFIX)"
  else
    CREATED_NEW+=("$dst")
    echo "[OK]        $rel — NUEVO creado"
  fi
done

if [ "$apply_failed" -gt 0 ]; then
  rollback
fi

# --- Fase E: verificación final de TODOS los hashes --------------------------------

verify_failed=0
for i in "${!ROW_DSTS[@]}"; do
  rel="${ROW_RELS[$i]}"
  h="$(sha_of "${ROW_DSTS[$i]}")"
  if [ "$h" != "${ROW_FINALS[$i]}" ]; then
    echo "[FALLO]     verificacion final: $rel no coincide con el hash FINAL esperado."
    verify_failed=1
  fi
done
if [ "$verify_failed" -gt 0 ]; then
  rollback
fi

# Limpieza de temporales (defensiva; los mv ya renombraron).
if [ "${#TMP_FILES[@]}" -gt 0 ]; then
  for t in "${TMP_FILES[@]}"; do
    rm -f "$t"
  done
fi

echo ""
echo "=== Resumen ==="
echo "Aplicados          : ${#APPLIED_MODIFIED[@]} modificados + ${#CREATED_NEW[@]} nuevos"
echo "Ya aplicados       : $already (hash exacto)"
echo "Conflictos         : 0"
echo "Backups conservados: ${#BACKED_UP_IDXS[@]} (sufijo $BACKUP_SUFFIX)"
echo ""
echo "El changeset quedo verificado byte a byte (SHA-256 final OK en todos los destinos)."
echo ""
echo "Validaciones posteriores recomendadas (offline, US\$0):"
echo "  bun install --frozen-lockfile"
echo "  bun test"
echo "  bun run lint"
exit 0

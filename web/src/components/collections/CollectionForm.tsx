import React from "react";
import { useState, useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertBanner, FormField, FlexRow, FlexColumn, TextInput, EditorButton, SPACING } from "../ui_primitives";
import { CollectionCreate } from "../../stores/ApiTypes";
import { trpcClient } from "../../trpc/client";
import { AddCircleOutlineIcon } from "@nodetool-ai/ui/icons";
import EmbeddingModelSelect from "../properties/EmbeddingModelSelect";
import { useTranslation } from "react-i18next";
import "./CollectionForm.css";

interface CollectionFormProps {
  onClose: () => void;
  onSuccess?: () => void;
}

const CollectionForm = ({ onClose, onSuccess }: CollectionFormProps) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [formData, setFormData] = useState<CollectionCreate>({
    name: "",
    embedding_model: ""
  });

  const createMutation = useMutation({
    mutationFn: async (body: CollectionCreate) => {
      const input: Parameters<typeof trpcClient.collections.create.mutate>[0] =
        { name: body.name, embedding_model: body.embedding_model };
      if (body.embedding_provider) {
        input.embedding_provider = body.embedding_provider;
      }
      return trpcClient.collections.create.mutate(input);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["collections"] });
      setFormData({ name: "", embedding_model: "" });
      onSuccess?.();
      onClose();
    }
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    createMutation.mutate(formData);
  };

  const isSubmitDisabled = useMemo(() => {
    return (
      !formData.name.trim() ||
      !formData.embedding_model.trim() ||
      createMutation.isPending
    );
  }, [formData.name, formData.embedding_model, createMutation.isPending]);

  const handleEmbeddingModelChange = (model: {
    type: string;
    id: string;
    provider: string;
  }) => {
    setFormData((prev) => ({
      ...prev,
      embedding_model: model.id,
      embedding_provider: model.provider
    }));
  };

  return (
    <FlexColumn
      component="form"
      onSubmit={handleSubmit}
     
      className="collection-form nt-web-collection-form-f0d7fc-styles"
    >
      <FlexRow gap={SPACING.lg} align="center" wrap>
        <TextInput
          label={t("screen_assets.collections.name")}
          className="nt-web-collection-form-f0d7fc-sx-1"
          value={formData.name}
          onChange={(e) =>
            setFormData((prev: { name: string; embedding_model: string }) => ({
              ...prev,
              name: e.target.value
            }))
          }
          placeholder={t("i18n-next5.collections.namePlaceholder")}
          required
          fullWidth
          size="small"
          disabled={createMutation.isPending}
          autoFocus
        />

        <FormField
          label={t("screen_assets.collections.embeddingModel")}
          compact
          className="nt-web-collection-form-f0d7fc-sx-2"
        >
          <EmbeddingModelSelect
            value={formData.embedding_model}
            provider={formData.embedding_provider ?? undefined}
            onChange={handleEmbeddingModelChange}
          />
        </FormField>

        <EditorButton
          type="submit"
          variant="contained"
          disabled={isSubmitDisabled}
          disableElevation
          className="nt-web-collection-form-f0d7fc-sx-3"
          loading={createMutation.isPending}
          startIcon={<AddCircleOutlineIcon />}
        >
          {createMutation.isPending ? t("screen_assets.collections.creating") : t("screen_assets.collections.create")}
        </EditorButton>
      </FlexRow>

      {createMutation.isError && (
        <AlertBanner severity="error" className="nt-web-collection-form-f0d7fc-sx-4">
          {createMutation.error instanceof Error
            ? createMutation.error.message
            : t("screen_assets.collections.createFailed")}
        </AlertBanner>
      )}
    </FlexColumn>
  );
};

export default CollectionForm;
